/**
 * Unfinalized depth = head − RPC finalized height (live finding 4).
 *
 * The two figures come from different readings: the head from the socket or
 * a 5 s poll, finalized from a 10 s poll. If either reading is stale (an
 * outage keeps the last value) the difference is wrong: 6 when the head kept
 * moving while finalized was stuck, 0 when the head went stale while finalized
 * caught up. Depth is shown only when both readings are recent and close
 * together in time; otherwise it is unknown.
 */
export const DEPTH_RULE = {
  /** Each reading must be at most this old. Two missed finalized polls. */
  maxAgeMs: 25_000,
  /** And the two readings at most this far apart: one finalized poll. */
  maxSkewMs: 12_000,
} as const;

export type Depth = { value: number; reason: null } | { value: null; reason: "loading" | "stale" };

export function unfinalizedDepth(head: number | null | undefined, headAt: number, fin: number | null | undefined, finAt: number, now: number): Depth {
  if (head == null || fin == null || !headAt || !finAt) return { value: null, reason: "loading" };
  if (now - headAt > DEPTH_RULE.maxAgeMs || now - finAt > DEPTH_RULE.maxAgeMs || Math.abs(headAt - finAt) > DEPTH_RULE.maxSkewMs) return { value: null, reason: "stale" };
  return { value: Math.max(0, head - fin), reason: null };
}

export const DEPTH_STALE_NOTE = "Head and finalized readings are not both current, so the depth is not shown.";
