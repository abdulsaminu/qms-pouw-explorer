import type { ListBlock } from "./live/store";
import type { FinalityLagSample } from "./live/store";
import { formatHeight } from "./format";

/**
 * Chart series for the Overview tiles. Calculation stays in BigInt; charts
 * receive scaled presentation values only, with the exact value kept beside
 * each point for tooltips and "View as table". Pending blocks are gaps,
 * never interpolated.
 */
export interface Point {
  height: number;
  /** Presentation value; null = gap (pending or missing). */
  y: number | null;
  /** Exact value for tooltip and table. */
  exact: string | null;
  pending: boolean;
}

export interface WindowInfo {
  count: number;
  from: number | null;
  to: number | null;
}

export function windowInfo(blocks: readonly ListBlock[]): WindowInfo {
  if (!blocks.length) return { count: 0, from: null, to: null };
  let from = Infinity;
  let to = -Infinity;
  for (const b of blocks) {
    from = Math.min(from, b.height);
    to = Math.max(to, b.height);
  }
  return { count: blocks.length, from, to };
}

export function windowCaption(w: WindowInfo, ageS: number | null): string {
  if (!w.count || w.from == null || w.to == null) return "No blocks loaded yet";
  const age = ageS == null ? "" : ageS < 2 ? " · updated just now" : ` · updated ${ageS} s ago`;
  return `Last ${w.count} blocks · heights ${formatHeight(w.from)}–${formatHeight(w.to)}${age}`;
}

const asc = (blocks: readonly ListBlock[]) => [...blocks].sort((a, b) => a.height - b.height);

/** Difficulty per block (integer, fits Number). */
export function difficultySeries(blocks: readonly ListBlock[]): Point[] {
  return asc(blocks).map((b) => ({
    height: b.height,
    y: b.difficulty != null ? Number(b.difficulty) : null,
    exact: b.difficulty != null ? b.difficulty.toString() : null,
    pending: !b.enriched,
  }));
}

/**
 * Cumulative paid-out allocation and burnt allocation over the window, in
 * attoQMS (exact) and QMS (presentation). Pending blocks add nothing and show
 * as gaps.
 */
export function allocationSeries(blocks: readonly ListBlock[]): { paid: Point[]; burnt: Point[]; totalPaid: bigint; totalBurnt: bigint } {
  let paid = 0n;
  let burnt = 0n;
  const P: Point[] = [];
  const B: Point[] = [];
  for (const b of asc(blocks)) {
    if (!b.rewards) {
      P.push({ height: b.height, y: null, exact: null, pending: true });
      B.push({ height: b.height, y: null, exact: null, pending: true });
      continue;
    }
    paid += b.rewards.paidOut;
    burnt += b.rewards.burntReward;
    P.push({ height: b.height, y: toQms(paid), exact: paid.toString(), pending: false });
    B.push({ height: b.height, y: toQms(burnt), exact: burnt.toString(), pending: false });
  }
  return { paid: P, burnt: B, totalPaid: paid, totalBurnt: burnt };
}
const toQms = (atto: bigint) => Number(atto / 10n ** 12n) / 1e6;

/** Median of a numeric list (null when empty). */
export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Finality lag samples measured by this tab, as a series in seconds. */
export function lagSeries(samples: readonly FinalityLagSample[]): Point[] {
  return [...samples]
    .sort((a, b) => a.height - b.height)
    .map((s) => ({ height: s.height, y: s.lagMs / 1000, exact: `${(s.lagMs / 1000).toFixed(1)} s`, pending: false }));
}

/** Minimum samples before a median is shown instead of "Measuring". */
export const LAG_MIN_SAMPLES = 3;
