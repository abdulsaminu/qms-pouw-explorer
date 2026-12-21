import { QmsDataError, type DataSource } from "./errors.js";
import { realClock, type Clock, type TokenBucket } from "./rateLimit.js";
import { readRateLimitHeaders, retryDelayAfter429 } from "./rateLimitHeaders.js";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpOptions {
  source: DataSource;
  fetch?: FetchFn | undefined;
  /** Per-attempt timeout. Default 15 s. */
  timeoutMs?: number | undefined;
  /** Retries after the first attempt, for network errors and 5xx. Default 2. */
  retries?: number | undefined;
  /** Retries after a 429, each waiting a bounded delay (rateLimitHeaders.ts). Default 2. */
  rateLimitRetries?: number | undefined;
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
  const maxRateRetries = o.rateLimitRetries ?? 2;
  let rateRetries = 0;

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
      const info = readRateLimitHeaders(res.headers, clock.now());
      if (info.remaining != null) o.bucket?.syncRemaining(info.remaining);
      if (res.ok) return res;
      void res.body?.cancel().catch(() => {}); // release the connection; error bodies are not read
      if (res.status === 429) {
        const wait = retryDelayAfter429(info, rateRetries);
        const err = new QmsDataError("rate_limited", o.source, endpoint, `${endpoint} is rate limited; retry in ${Math.ceil(wait / 1000)} s`, {
          status: 429,
          retryAfterMs: wait,
        });
        if (rateRetries >= maxRateRetries) throw err;
        rateRetries++;
        attempt--; // 429 retries have their own bounded budget
        if (o.bucket) o.bucket.pauseFor(wait);
        else {
          try {
            await clock.sleep(wait, r.signal);
          } catch {
            throw aborted(o.source, endpoint);
          }
        }
        continue;
      } else if (res.status === 404) {
        throw new QmsDataError("not_found", o.source, endpoint, `${endpoint} was not found`, { status: 404 });
      } else {
        failure = new QmsDataError("http", o.source, endpoint, `${endpoint} returned HTTP ${res.status}`, { status: res.status });
        if (res.status < 500) throw failure;
      }
    }

    if (attempt >= retries) throw failure!;
    const wait = base * 2 ** attempt * (1 + 0.5 * rand());
    try {
      await clock.sleep(wait, r.signal);
    } catch {
      throw aborted(o.source, endpoint);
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
