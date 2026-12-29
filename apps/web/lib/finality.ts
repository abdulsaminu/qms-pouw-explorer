import { DEPTH_MAX_AGE_MS } from "./depth";

/** Head, safe and finalized from one RPC request. Null: the node did not answer for that tag. */
export interface Heights {
  head: number;
  safe: number | null;
  finalized: number | null;
}

export interface HeightRow {
  height: number | null;
  /** Blocks behind the head, or null when unknown or when the reading is old. */
  behind: number | null;
}

export interface FinalityView {
  stale: boolean;
  ageS: number;
  head: HeightRow;
  safe: HeightRow;
  finalized: HeightRow;
  /** The usual order is finalized ≤ safe ≤ head. The nodes behind one endpoint can disagree briefly. */
  ordered: boolean;
  /** Heights above finalized up to the head, newest first (capped). Empty when unknown or old. */
  awaiting: number[];
  awaitingCount: number | null;
}

export const AWAITING_MAX = 12;

/** What may be said about a reading, given its age. An old reading keeps its heights but makes no claim about distance. */
export function finalityView(r: Heights, readAt: number, now: number): FinalityView {
  const age = Math.max(0, now - readAt);
  const stale = age > DEPTH_MAX_AGE_MS;
  const row = (height: number | null): HeightRow => ({ height, behind: height == null || stale ? null : Math.max(0, r.head - height) });
  const fin = row(r.finalized);
  const known = [r.finalized, r.safe, r.head].filter((h): h is number => h != null);
  return {
    stale,
    ageS: Math.round(age / 1000),
    head: row(r.head),
    safe: row(r.safe),
    finalized: fin,
    ordered: known.every((h, i) => i === 0 || known[i - 1]! <= h),
    awaiting: Array.from({ length: Math.min(AWAITING_MAX, fin.behind ?? 0) }, (_, i) => r.head - i),
    awaitingCount: fin.behind,
  };
}
