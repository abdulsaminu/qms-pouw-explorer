import { QmsDataError, type DataSource } from "./errors.js";
import { realClock, type Clock, type TokenBucket } from "./rateLimit.js";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpOptions {
  source: DataSource;
  fetch?: FetchFn | undefined;
  /** Per-attempt timeout. Default 15 s. */
  timeoutMs?: number | undefined;
  /** Retries after the first attempt, for network errors and 5xx. Default 2. */
  retries?: number | undefined;
  /** Base back-off; attempt k waits base·2^k plus up to 50 % jitter. Default 500 ms. */
  backoffMs?: number | undefined;
  bucket?: TokenBucket | undefined;
  clock?: Clock | undefined;
  random?: (() => number) | undefined;
}

export interface RequestOpts {
  signal?: AbortSignal | undefined;
  method?: "GET" | "HEAD" | undefined;
  accept?: string | undefined;
}

/** Longest pause honoured from a rate-limit reset header. */
const MAX_RESET_MS = 65_000;

/**
 * Parses Blockscout's x-ratelimit-reset. Phase 1 samples carry values such as
 * "48618" alongside a ~60 s window, i.e. milliseconds until the window resets.
 * Values that look like seconds (≤ 120) are converted; anything else is capped.
 */
export function parseResetMs(v: string | null): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  const ms = n <= 120 ? n * 1000 : n;
  return Math.min(ms, MAX_RESET_MS);
}

/**
 * fetch with a timeout, ordered rate limiting, retries with jitter for
 * transient failures, and typed errors. Returns the Response for 2xx; the
 * caller reads the body.
 */
export async function request(url: string, endpoint: string, o: HttpOptions, r: RequestOpts = {}): Promise<Response> {
  const f = o.fetch ?? ((i, init) => globalThis.fetch(i, init));
  const clock = o.clock ?? realClock;
  const rand = o.random ?? Math.random;
  const retries = o.retries ?? 2;
  const base = o.backoffMs ?? 500;
  const timeoutMs = o.timeoutMs ?? 15_000;

  for (let attempt = 0; ; attempt++) {
    if (r.signal?.aborted) throw aborted(o.source, endpoint);
    try {
      await o.bucket?.take(r.signal);
    } catch {
      throw aborted(o.source, endpoint);
    }

    const ac = new AbortController();
    const onAbort = () => ac.abort();
    r.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => ac.abort(new DOMException("timeout", "TimeoutError")), timeoutMs);
    let res: Response | undefined;
    let failure: QmsDataError | undefined;
    try {
      res = await f(url, { method: r.method ?? "GET", headers: { accept: r.accept ?? "application/json" }, signal: ac.signal });
    } catch (e) {
      if (r.signal?.aborted) throw aborted(o.source, endpoint);
      const timedOut = ac.signal.aborted;
      failure = new QmsDataError("network", o.source, endpoint, timedOut ? `${endpoint} timed out after ${timeoutMs} ms` : `${endpoint} could not be reached`, {
        cause: e,
      });
    } finally {
      clearTimeout(timer);
      r.signal?.removeEventListener("abort", onAbort);
    }

    if (res) {
      const remaining = Number(res.headers.get("x-ratelimit-remaining"));
      if (res.headers.has("x-ratelimit-remaining")) o.bucket?.syncRemaining(remaining);
      if (res.ok) return res;
      if (res.status === 429) {
        const wait = parseResetMs(res.headers.get("x-ratelimit-reset")) ?? parseResetMs(res.headers.get("retry-after")) ?? 5_000;
        o.bucket?.pauseFor(wait);
        failure = new QmsDataError("rate_limited", o.source, endpoint, `${endpoint} is rate limited; retry in ${Math.ceil(wait / 1000)} s`, {
          status: 429,
          retryAfterMs: wait,
        });
        // With a bucket, the next attempt waits for the reset; without one we give up.
        if (!o.bucket) throw failure;
      } else if (res.status === 404) {
        throw new QmsDataError("not_found", o.source, endpoint, `${endpoint} was not found`, { status: 404 });
      } else {
        failure = new QmsDataError("http", o.source, endpoint, `${endpoint} returned HTTP ${res.status}`, { status: res.status });
        if (res.status < 500) throw failure;
      }
    }

    if (attempt >= retries) throw failure!;
    if (failure!.kind !== "rate_limited") {
      const wait = base * 2 ** attempt * (1 + 0.5 * rand());
      try {
        await clock.sleep(wait, r.signal);
      } catch {
        throw aborted(o.source, endpoint);
      }
    }
  }
}

export async function requestJson(url: string, endpoint: string, o: HttpOptions, r: RequestOpts = {}): Promise<unknown> {
  const res = await request(url, endpoint, o, r);
  try {
    return await res.json();
  } catch (e) {
    throw new QmsDataError("schema", o.source, endpoint, `${endpoint} did not return JSON`, { cause: e });
  }
}

const aborted = (source: DataSource, endpoint: string) => new QmsDataError("aborted", source, endpoint, `${endpoint} was cancelled`);
