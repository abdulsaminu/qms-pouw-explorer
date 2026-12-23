import { isEnriched, isQmsDataError, type RawBsBlock } from "@qms-pouw/qms-data";
import { CADENCE } from "./network";

/** Blocks this close to the head may simply not be indexed by Blockscout yet. */
export const INDEXING_DEPTH = 20;
/** Re-checks after a 404: Blockscout usually follows the RPC within about 3 s. */
const INDEXING_OFFSETS = [3_000, ...CADENCE.enrichment];
const LAST_OFFSET = INDEXING_OFFSETS[INDEXING_OFFSETS.length - 1]!;
const FINALITY_RECHECK = { everyMs: 10_000, forMs: 60_000 } as const;

export const nearHead = (height: number, head: number | null): boolean => head == null || head - height <= INDEXING_DEPTH;

const until = (offsets: readonly number[], age: number): number | false => {
  const next = offsets.find((o) => o > age);
  return next != null ? Math.max(250, next - age) : false;
};

export interface ExplorerPollInput {
  data: RawBsBlock | undefined;
  error: unknown;
  nearHead: boolean;
  /** When this page first asked for the block. */
  firstMs: number;
  /** When this page first saw the block finalized by the RPC tag; null while unfinalized. */
  finalSinceMs: number | null;
  now: number;
}

/**
 * Delay until the next Blockscout read of one block; false stops. Always bounded:
 *  - 404 near the head (RPC has the block, Blockscout has not indexed it): +3, +10, +20, +40, +60 s;
 *  - unenriched: +10, +20, +40, +60 s, then "Still pending" offers Check again;
 *  - enriched, but its finality is older than the RPC tag: every 10 s for a minute.
 */
export function explorerInterval(i: ExplorerPollInput): number | false {
  const age = i.now - i.firstMs;
  if (!i.data) return isQmsDataError(i.error) && i.error.kind === "not_found" && i.nearHead ? until(INDEXING_OFFSETS, age) : false;
  if (!isEnriched(i.data)) return until(CADENCE.enrichment, age);
  if (i.finalSinceMs != null && i.data.finality !== "finalized" && i.now - i.finalSinceMs < FINALITY_RECHECK.forMs) return FINALITY_RECHECK.everyMs;
  return false;
}

/** True while a 404 still means "not indexed yet" and re-checks remain; afterwards it is shown as not found. */
export const awaitingIndex = (error: unknown, errorAtMs: number, isNearHead: boolean, firstMs: number): boolean =>
  isQmsDataError(error) && error.kind === "not_found" && isNearHead && errorAtMs - firstMs < LAST_OFFSET;
