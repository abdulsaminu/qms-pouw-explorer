/**
 * Rate-limit header interpretation, kept in one place so it can be corrected
 * without touching the HTTP client.
 *
 * Evidence for `x-ratelimit-reset` (21 Dec 2026):
 * - Blockscout source docs (apps/block_scout_web/rate_limits.md): "Time to
 *   reset rate limits in milliseconds"; the headers may be -1 when rate
 *   limiting is disabled or on an internal error.
 * - Measured on testnet.qmsscan.io: over three intervals of 3,198 / 3,184 /
 *   3,253 ms the value fell by 3,182 / 3,258 / 3,194, i.e. a millisecond
 *   countdown to the window reset.
 *
 * Retry behaviour stays bounded whatever the header says: see `retryDelayAfter429`.
 */

export interface RateLimitInfo {
  limit: number | null;
  remaining: number | null;
  /** Milliseconds until the window resets, as stated by the server; null if absent, -1 or malformed. */
  resetMs: number | null;
  /** Retry-After converted to milliseconds (delta-seconds or HTTP-date). */
  retryAfterMs: number | null;
}

/** Bounds for any wait derived from server headers. */
export const RATE_LIMIT_BOUNDS = { minWaitMs: 1_000, maxWaitMs: 60_000, fallbackBaseMs: 5_000 } as const;

const int = (v: string | null): number | null => {
  if (v == null || !/^-?\d+$/.test(v.trim())) return null;
  const n = Number(v.trim());
  return Number.isSafeInteger(n) ? n : null;
};

export function readRateLimitHeaders(h: Headers, nowMs: number = Date.now()): RateLimitInfo {
  const limit = int(h.get("x-ratelimit-limit"));
  const remaining = int(h.get("x-ratelimit-remaining"));
  const reset = int(h.get("x-ratelimit-reset"));
  return {
    limit: limit != null && limit >= 0 ? limit : null,
    remaining: remaining != null && remaining >= 0 ? remaining : null,
    resetMs: reset != null && reset >= 0 ? reset : null,
    retryAfterMs: parseRetryAfter(h.get("retry-after"), nowMs),
  };
}

/** RFC 9110 Retry-After: delta-seconds or an HTTP-date. */
export function parseRetryAfter(v: string | null, nowMs: number = Date.now()): number | null {
  if (v == null || v.trim() === "") return null;
  const s = v.trim();
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.max(0, t - nowMs) : null;
}

/**
 * How long to wait before retry number `attempt` (0-based) after a 429.
 * Uses the server's reset or Retry-After when present, clamped to
 * [1 s, 60 s]; otherwise exponential back-off 5 s, 10 s, 20 s … capped at 60 s.
 */
export function retryDelayAfter429(info: RateLimitInfo, attempt: number): number {
  const { minWaitMs, maxWaitMs, fallbackBaseMs } = RATE_LIMIT_BOUNDS;
  const stated = info.resetMs ?? info.retryAfterMs;
  const ms = stated != null ? stated : fallbackBaseMs * 2 ** attempt;
  return Math.min(maxWaitMs, Math.max(minWaitMs, ms));
}
