import { readRateLimitHeaders, retryDelayAfter429, schemas } from "@qms-pouw/qms-data";
import { ChainView, type ChainSource } from "./chain.js";
import { DEFAULT_PROXY_CONFIG, type ProxyConfig } from "./config.js";
import { Bucket, ClientLimiter, Lru, QueueFullError, Semaphore, type Now } from "./limits.js";

/** Cache-Control values approved in Phase 2 (no-transform added so no CDN re-encodes the gzip bytes). */
export const CACHE = {
  finalized: "public, s-maxage=31536000, immutable, no-transform",
  unfinalized: "public, s-maxage=10, stale-while-revalidate=30, no-transform",
  notFound: "public, s-maxage=5",
  noStore: "no-store",
} as const;

export type ProxyErrorCode =
  | "no_route"
  | "method_not_allowed"
  | "unexpected_query"
  | "invalid_network"
  | "invalid_height"
  | "height_out_of_range"
  | "network_mismatch"
  | "network_reset"
  | "chain_unavailable"
  | "rate_limited"
  | "busy"
  | "not_found"
  | "upstream_rate_limited"
  | "upstream_error"
  | "upstream_unreachable"
  | "upstream_timeout"
  | "upstream_invalid";

export interface ProxyEvent {
  route: "metadata" | "instance" | "none";
  status: number;
  code?: ProxyErrorCode | undefined;
  height?: number | undefined;
  cache?: "hit" | "miss" | undefined;
  upstreamAttempts?: number | undefined;
  bytes?: number | undefined;
}

export interface ProxyDeps {
  chain: ChainSource;
  fetch?: typeof fetch;
  now?: Now;
  /** Observability hook (logging, metrics, tests). */
  onEvent?: (e: ProxyEvent) => void;
}

export interface RequestContext {
  /** Client address supplied by the platform; overrides headers. */
  clientIp?: string;
}

const GENESIS_RE = /^0x[0-9a-f]{64}$/;
const HEIGHT_RE = /^(0|[1-9][0-9]{0,15})$/;
const FILENAME_RE = /^attachment; filename="qubo-instance-block-\d{1,16}\.mtx\.gz"$/;

const baseHeaders = (): Headers => new Headers({ "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });

/**
 * Same-origin QUBO proxy as a standard fetch handler (Request → Response).
 * Next.js route handlers, Node's http server and tests all call `handle`.
 *
 * Routes (fixed-path forwarder, not an open proxy):
 *   GET|HEAD {prefix}/{genesisHash}/{height}            → /v1/blocks/{height}/qubo
 *   GET|HEAD {prefix}/{genesisHash}/{height}/instance   → /v1/blocks/{height}/qubo/instance
 */
export function createQuboProxy(partial: Partial<ProxyConfig> & Pick<ProxyConfig, "genesisHash">, deps: ProxyDeps) {
  const cfg: ProxyConfig = { ...DEFAULT_PROXY_CONFIG, ...partial, genesisHash: partial.genesisHash.toLowerCase() };
  const now = deps.now ?? Date.now;
  const f = deps.fetch ?? ((i: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(i, init));
  const emit = deps.onEvent ?? (() => {});
  const chain = new ChainView(deps.chain, { ttlMs: cfg.chainCacheMs, staleMs: cfg.chainStaleMs, genesisTtlMs: cfg.genesisCacheMs }, now);
  const slots = new Semaphore(cfg.maxConcurrentInstances, cfg.maxQueue);
  const upstreamBudget = new Bucket(cfg.upstreamRatePerSecond / 1000, cfg.upstreamBurst, now);
  const clients = new ClientLimiter(cfg.clientRatePerMinute, cfg.clientBurst, cfg.maxTrackedClients, now);
  /** Finalized metadata only: the body text exactly as received. Keyed by genesis + height. */
  const metaCache = new Lru<string, string>(cfg.metadataCacheEntries);
  const metaInflight = new Map<string, Promise<UpstreamResult>>();
  const prefix = cfg.routePrefix.replace(/\/+$/, "");

  function error(status: number, code: ProxyErrorCode, message: string, opts: { cache?: string; retryAfterS?: number; extra?: Record<string, unknown>; route?: ProxyEvent["route"]; height?: number } = {}): Response {
    const h = baseHeaders();
    h.set("content-type", "application/json; charset=utf-8");
    h.set("cache-control", opts.cache ?? CACHE.noStore);
    if (opts.retryAfterS != null) h.set("retry-after", String(Math.max(1, Math.ceil(opts.retryAfterS))));
    if (status === 405) h.set("allow", "GET, HEAD");
    emit({ route: opts.route ?? "none", status, code, height: opts.height });
    return new Response(JSON.stringify({ error: code, message, ...opts.extra }), { status, headers: h });
  }

  function clientKey(req: Request, ctx?: RequestContext): string {
    if (ctx?.clientIp) return ctx.clientIp;
    if (cfg.trustForwardedFor) {
      const xff = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
      if (xff) return xff;
      const real = req.headers.get("x-real-ip")?.trim();
      if (real) return real;
    }
    return "unknown";
  }

  async function takeUpstreamToken(signal: AbortSignal): Promise<boolean> {
    const deadline = now() + cfg.upstreamTokenWaitMs;
    for (;;) {
      if (upstreamBudget.tryTake()) return true;
      const wait = upstreamBudget.msUntilToken();
      if (now() + wait > deadline || signal.aborted) return false;
      await sleep(wait, signal).catch(() => {});
    }
  }

  type UpstreamResult =
    | { kind: "ok"; res: Response; attempts: number }
    | { kind: "status"; status: number; res: Response; attempts: number }
    | { kind: "timeout"; attempts: number }
    | { kind: "unreachable"; attempts: number }
    | { kind: "aborted"; attempts: number };

  /** One upstream request with timeout, one retry on network error or 5xx, client cancellation passed through. */
  async function upstream(path: string, method: "GET" | "HEAD", accept: string, clientSignal: AbortSignal): Promise<UpstreamResult> {
    let attempts = 0;
    for (;;) {
      attempts++;
      const ac = new AbortController();
      const onAbort = () => ac.abort(clientSignal.reason);
      clientSignal.addEventListener("abort", onAbort, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ac.abort(new DOMException("upstream timeout", "TimeoutError"));
      }, cfg.upstreamTimeoutMs);
      let out: UpstreamResult;
      try {
        const res = await f(cfg.upstreamBase + path, {
          method,
          headers: { accept, "accept-encoding": "identity", "user-agent": "qms-pouw-explorer-proxy/0.1" },
          signal: ac.signal,
          redirect: "error",
        });
        out = res.ok ? { kind: "ok", res, attempts } : { kind: "status", status: res.status, res, attempts };
        // Keep the abort link for the body; the caller detaches it when the body ends.
        if (res.ok) {
          clearTimeout(timer);
          (res as Response & { __detach?: () => void; __abort?: (r: unknown) => void }).__detach = () => clientSignal.removeEventListener("abort", onAbort);
          (res as Response & { __abort?: (r: unknown) => void }).__abort = (r) => ac.abort(r);
          return out;
        }
      } catch {
        out = clientSignal.aborted ? { kind: "aborted", attempts } : timedOut ? { kind: "timeout", attempts } : { kind: "unreachable", attempts };
      }
      clearTimeout(timer);
      clientSignal.removeEventListener("abort", onAbort);
      const retryable = out.kind === "unreachable" || out.kind === "timeout" || (out.kind === "status" && out.status >= 500);
      if (!retryable || attempts > cfg.upstreamRetries || clientSignal.aborted) return out;
      if (out.kind === "status") void out.res.body?.cancel().catch(() => {});
      await sleep(cfg.upstreamRetryDelayMs, clientSignal).catch(() => {});
      if (clientSignal.aborted) return { kind: "aborted", attempts };
      if (!(await takeUpstreamToken(clientSignal))) return { kind: "status", status: 503, res: new Response(null, { status: 503 }), attempts };
    }
  }

  /** Maps a non-success upstream result to our response. */
  function upstreamFailure(r: Exclude<UpstreamResult, { kind: "ok" }>, route: ProxyEvent["route"], height: number): Response {
    if (r.kind === "status") {
      const body = r.res.body;
      if (body) void body.cancel().catch(() => {});
      if (r.status === 404) return error(404, "not_found", `No QUBO data for block ${height}.`, { cache: CACHE.notFound, route, height });
      if (r.status === 429) {
        const wait = retryDelayAfter429(readRateLimitHeaders(r.res.headers, now()), 0);
        return error(503, "upstream_rate_limited", "The QMS QUBO service is rate limiting this explorer. Try again shortly.", { retryAfterS: wait / 1000, route, height });
      }
      return error(502, "upstream_error", `The QMS QUBO service returned HTTP ${r.status}.`, { extra: { upstreamStatus: r.status }, route, height });
    }
    if (r.kind === "timeout") return error(504, "upstream_timeout", `The QMS QUBO service did not answer within ${cfg.upstreamTimeoutMs / 1000} s.`, { route, height });
    if (r.kind === "aborted") return error(499 as number, "upstream_unreachable", "The request was cancelled.", { route, height });
    return error(502, "upstream_unreachable", "The QMS QUBO service could not be reached.", { route, height });
  }

  async function cacheControlFor(height: number): Promise<string> {
    const fin = await chain.finalizedHeight();
    return fin != null && height <= fin ? CACHE.finalized : CACHE.unfinalized;
  }

  // ------------------------------------------------------------- metadata

  async function metadata(height: number, method: "GET" | "HEAD", signal: AbortSignal): Promise<Response> {
    const key = `${cfg.genesisHash}:${height}`;
    const cached = metaCache.get(key);
    if (cached !== undefined) return metaResponse(cached, CACHE.finalized, "hit", method, height, 0);

    let p = metaInflight.get(key);
    if (!p) {
      // Coalesced: concurrent requests for the same block share one upstream call.
      // The shared call is not bound to any one client's cancellation.
      const shared = new AbortController().signal;
      p = (async (): Promise<UpstreamResult> => {
        if (!(await takeUpstreamToken(shared))) return { kind: "status", status: 503, res: new Response(null, { status: 503 }), attempts: 0 };
        return upstream(`/v1/blocks/${height}/qubo`, "GET", "application/json", shared);
      })();
      metaInflight.set(key, p);
      void p.finally(() => metaInflight.delete(key)).catch(() => {});
    }
    const r = await raceAbort(p, signal);
    if (r === "aborted") return error(499, "upstream_unreachable", "The request was cancelled.", { route: "metadata", height });
    if (r.kind !== "ok") {
      if (r.kind === "status" && r.status === 503 && r.attempts === 0) return error(503, "busy", "The proxy is at its upstream request budget. Try again shortly.", { retryAfterS: 1, route: "metadata", height });
      return upstreamFailure(r, "metadata", height);
    }

    // Each waiter reads its own copy of the body text.
    let text: string;
    const resX = r.res as Response & { __abort?: (reason: unknown) => void };
    const readTimer = setTimeout(() => resX.__abort?.(new DOMException("body timeout", "TimeoutError")), cfg.upstreamTimeoutMs);
    try {
      text = await sharedText(r.res);
    } catch {
      clearTimeout(readTimer);
      return error(502, "upstream_unreachable", "The QMS QUBO service response was cut off.", { route: "metadata", height });
    }
    clearTimeout(readTimer);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return error(502, "upstream_invalid", "The QMS QUBO service did not return JSON.", { route: "metadata", height });
    }
    const ok = schemas.quboMeta.safeParse(parsed);
    if (!ok.success) return error(502, "upstream_invalid", "The QMS QUBO service response did not match the expected shape.", { route: "metadata", height, extra: { issues: ok.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) } });
    if (ok.data.block_number !== height) return error(502, "upstream_invalid", `Asked for block ${height}, the QMS QUBO service answered for block ${ok.data.block_number}.`, { route: "metadata", height });

    const cc = await cacheControlFor(height);
    if (cc === CACHE.finalized) metaCache.set(key, text);
    return metaResponse(text, cc, "miss", method, height, r.attempts);
  }

  function metaResponse(text: string, cc: string, cache: "hit" | "miss", method: "GET" | "HEAD", height: number, attempts: number): Response {
    const h = baseHeaders();
    h.set("content-type", "application/json; charset=utf-8");
    h.set("cache-control", cc);
    h.set("x-proxy-cache", cache);
    const bytes = new TextEncoder().encode(text);
    h.set("content-length", String(bytes.byteLength));
    emit({ route: "metadata", status: 200, height, cache, upstreamAttempts: attempts, bytes: bytes.byteLength });
    return new Response(method === "HEAD" ? null : bytes, { status: 200, headers: h });
  }

  // ------------------------------------------------------------- instance

  async function instance(height: number, method: "GET" | "HEAD", signal: AbortSignal): Promise<Response> {
    let release: () => void;
    try {
      release = await slots.acquire(cfg.queueWaitMs, signal);
    } catch (e) {
      if (e instanceof QueueFullError)
        return error(503, "busy", `All ${cfg.maxConcurrentInstances} instance download slots are in use. Try again shortly.`, { retryAfterS: 2, route: "instance", height });
      return error(499, "upstream_unreachable", "The request was cancelled.", { route: "instance", height });
    }
    let handedOver = false;
    try {
      if (!(await takeUpstreamToken(signal))) return error(503, "busy", "The proxy is at its upstream request budget. Try again shortly.", { retryAfterS: 1, route: "instance", height });
      const r = await upstream(`/v1/blocks/${height}/qubo/instance`, method, "application/gzip", signal);
      if (r.kind !== "ok") return upstreamFailure(r, "instance", height);
      const res = r.res as Response & { __detach?: () => void; __abort?: (reason: unknown) => void };

      const enc = res.headers.get("content-encoding");
      if (enc && enc.toLowerCase() !== "identity") {
        res.__abort?.(new Error("refused"));
        res.__detach?.();
        return error(502, "upstream_invalid", `The QMS QUBO service sent the instance with Content-Encoding "${enc}"; the original gzip bytes cannot be guaranteed.`, { route: "instance", height });
      }
      const ctype = (res.headers.get("content-type") ?? "").toLowerCase();
      if (!/^application\/(gzip|x-gzip|octet-stream)\b/.test(ctype)) {
        res.__abort?.(new Error("refused"));
        res.__detach?.();
        return error(502, "upstream_invalid", `The QMS QUBO service sent "${ctype || "no content type"}" instead of a gzip file.`, { route: "instance", height });
      }
      const lenHeader = res.headers.get("content-length");
      const expectedLen = lenHeader != null && /^\d+$/.test(lenHeader) ? Number(lenHeader) : null;

      const headers = baseHeaders();
      headers.set("content-type", "application/gzip");
      headers.set("cache-control", await cacheControlFor(height));
      const disp = res.headers.get("content-disposition");
      headers.set("content-disposition", disp && FILENAME_RE.test(disp) ? disp : `attachment; filename="qubo-instance-block-${height}.mtx.gz"`);
      if (expectedLen != null) {
        headers.set("content-length", String(expectedLen));
        // Next.js sends streamed bodies chunked and drops Content-Length; this keeps the size for progress and completeness.
        headers.set("x-instance-bytes", String(expectedLen));
      }

      if (method === "HEAD" || !res.body) {
        res.__detach?.();
        void res.body?.cancel().catch(() => {});
        emit({ route: "instance", status: 200, height, upstreamAttempts: r.attempts });
        return new Response(null, { status: 200, headers });
      }

      // Check the gzip magic number before committing to a 200.
      const reader = res.body.getReader();
      const head: Uint8Array[] = [];
      let headLen = 0;
      try {
        while (headLen < 2) {
          const x = await reader.read();
          if (x.done) break;
          head.push(x.value);
          headLen += x.value.byteLength;
        }
      } catch {
        res.__detach?.();
        return error(signal.aborted ? 499 : 502, "upstream_unreachable", "The instance download from QMS was interrupted.", { route: "instance", height });
      }
      const first = concat(head);
      if (first.byteLength < 2 || first[0] !== 0x1f || first[1] !== 0x8b) {
        void reader.cancel().catch(() => {});
        res.__detach?.();
        return error(502, "upstream_invalid", "The QMS QUBO service response is not a gzip file.", { route: "instance", height });
      }

      // Stream through unchanged; verify the byte count at the end; release the slot on any exit.
      let sent = 0;
      let finished = false;
      let bodyTimedOut = false;
      const bodyTimer = setTimeout(() => {
        // Abort the upstream request and stop reading even if the body ignores the abort.
        bodyTimedOut = true;
        res.__abort?.(new DOMException("body timeout", "TimeoutError"));
        void reader.cancel("body timeout").catch(() => {});
      }, cfg.bodyTimeoutMs);
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(bodyTimer);
        res.__detach?.();
        release();
      };
      const out = new ReadableStream<Uint8Array>({
        start(ctl) {
          ctl.enqueue(first);
          sent += first.byteLength;
        },
        async pull(ctl) {
          try {
            const x = await reader.read();
            if (x.done) {
              if (bodyTimedOut) {
                finish();
                emit({ route: "instance", status: 200, code: "upstream_timeout", height, bytes: sent });
                ctl.error(new Error(`instance download exceeded ${cfg.bodyTimeoutMs} ms after ${sent} bytes`));
                return;
              }
              if (expectedLen != null && sent !== expectedLen) {
                finish();
                emit({ route: "instance", status: 200, code: "upstream_invalid", height, bytes: sent });
                ctl.error(new Error(`instance truncated: ${sent} of ${expectedLen} bytes`));
                return;
              }
              finish();
              emit({ route: "instance", status: 200, height, upstreamAttempts: r.attempts, bytes: sent });
              ctl.close();
              return;
            }
            sent += x.value.byteLength;
            if (expectedLen != null && sent > expectedLen) {
              finish();
              void reader.cancel().catch(() => {});
              ctl.error(new Error(`instance longer than its Content-Length (${expectedLen})`));
              return;
            }
            ctl.enqueue(x.value);
          } catch (e) {
            finish();
            ctl.error(e);
          }
        },
        cancel(reason) {
          // Client went away: stop the upstream transfer and free the slot.
          finish();
          return reader.cancel(reason).catch(() => {});
        },
      });
      handedOver = true;
      return new Response(out, { status: 200, headers });
    } finally {
      if (!handedOver) release();
    }
  }

  // ------------------------------------------------------------- entry

  async function handle(req: Request, ctx?: RequestContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    if (!(path === prefix || path.startsWith(prefix + "/"))) return error(404, "no_route", "No such route.");
    const parts = path.slice(prefix.length + 1).split("/");
    const route: ProxyEvent["route"] = parts.length === 2 ? "metadata" : parts.length === 3 && parts[2] === "instance" ? "instance" : "none";
    if (route === "none") return error(404, "no_route", "No such route. Expected {genesisHash}/{height} or {genesisHash}/{height}/instance.");
    if (req.method !== "GET" && req.method !== "HEAD") return error(405, "method_not_allowed", "Only GET and HEAD are supported.", { route });
    if (url.search !== "") return error(400, "unexpected_query", "These routes take no query parameters.", { route });

    const [g, hs] = parts as [string, string];
    if (!GENESIS_RE.test(g)) return error(400, "invalid_network", "The network identifier must be the full lower-case genesis hash (0x followed by 64 hex digits).", { route });
    if (!HEIGHT_RE.test(hs) || !Number.isSafeInteger(Number(hs))) return error(400, "invalid_height", "The block height must be a non-negative integer without leading zeros.", { route });
    const height = Number(hs);

    const wait = clients.check(clientKey(req, ctx));
    if (wait > 0) return error(429, "rate_limited", "Too many requests from this client.", { retryAfterS: wait / 1000, route, height });

    const live = await chain.liveGenesis();
    if (live == null) return error(503, "chain_unavailable", "The QMS RPC could not be reached to confirm the network.", { retryAfterS: 5, route, height });
    if (live !== cfg.genesisHash)
      return error(503, "network_reset", "The live network no longer matches this explorer's configured genesis hash. The network may have been reset.", { route, height, retryAfterS: 60 });
    if (g !== live) return error(409, "network_mismatch", "This network identifier does not match the live network.", { route, height, extra: { expected: live } });

    const head = await chain.headHeight();
    if (head == null) return error(503, "chain_unavailable", "The QMS RPC could not be reached to read the chain head.", { retryAfterS: 5, route, height });
    if (height > head + cfg.futureHeightSlack) return error(400, "height_out_of_range", `Block ${height} is beyond the chain head (${head}).`, { route, height, extra: { head } });

    const method = req.method as "GET" | "HEAD";
    return route === "metadata" ? metadata(height, method, req.signal) : instance(height, method, req.signal);
  }

  return {
    handle,
    config: cfg,
    /** For health checks and tests. */
    stats: () => ({ instanceSlotsInUse: slots.inUse, instanceQueue: slots.queued, metadataCached: metaCache.size, clientsTracked: clients.tracked }),
  };
}
export type QuboProxy = ReturnType<typeof createQuboProxy>;

/** Next.js App Router: `export const { GET, HEAD } = routeHandlers(proxy)` in app/api/qubo/[...path]/route.ts. */
export function routeHandlers(proxy: QuboProxy) {
  const h = (req: Request) => proxy.handle(req);
  return { GET: h, HEAD: h };
}

// ------------------------------------------------------------------ helpers

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const n = parts.reduce((a, p) => a + p.byteLength, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

const textCache = new WeakMap<Response, Promise<string>>();
/** Lets several coalesced waiters read one upstream body. */
function sharedText(res: Response): Promise<string> {
  let p = textCache.get(res);
  if (!p) {
    p = res.text();
    textCache.set(res, p);
  }
  return p;
}

async function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T | "aborted"> {
  if (signal.aborted) return "aborted";
  return new Promise<T | "aborted">((resolve, reject) => {
    const onAbort = () => resolve("aborted");
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}
