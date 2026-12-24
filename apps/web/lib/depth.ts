/**
 * Unfinalized depth = head − RPC finalized height (live finding 4).
 *
 * Both heights must come from the same RPC request. Subtracting the finalized
 * poll from the live head (socket or its own poll) is wrong whenever a block
 * arrives between the two readings, even with every source healthy. Judging
 * freshness by the head is wrong too: a quiet spell between blocks is normal.
 * So depth uses the pair read by the 10 s finalized poll, and is unknown only
 * when that pair is old.
 */
export const DEPTH_MAX_AGE_MS = 25_000; // two missed finalized polls

/** Finalized height, and the head read in the same RPC request (null if unknown). */
export interface FinalizedReading {
  finalized: number;
  head: number | null;
}

export type Depth = { value: number; reason: null } | { value: null; reason: "loading" | "stale" };

export function unfinalizedDepth(r: FinalizedReading | null | undefined, readAt: number, now: number): Depth {
  if (r?.head == null || !readAt) return { value: null, reason: "loading" };
  if (now - readAt > DEPTH_MAX_AGE_MS) return { value: null, reason: "stale" };
  return { value: Math.max(0, r.head - r.finalized), reason: null };
}

export const DEPTH_NOTE = "RPC head minus RPC finalized height, read together every 10 s. The head shown here can be newer.";
export const DEPTH_STALE_NOTE = "The last RPC reading is more than 25 s old, so the depth is not shown.";
