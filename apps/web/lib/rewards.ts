import type { ListBlock } from "./live/store";

/** Rewards and fees of one fixed set of blocks. Every sum covers the same blocks. */
export interface RewardTotals {
  /** Blocks counted: finalized, with reward data. */
  count: number;
  from: number;
  to: number;
  /** Heights between from and to that are not counted, because their reward data is missing here. */
  missing: number;
  newBlock: bigint;
  proof: bigint;
  finalization: bigint;
  burnt: bigint;
  /** newBlock + proof + finalization */
  paidOut: bigint;
  /** paidOut + burnt */
  gross: bigint;
  /** Null when any counted block lacks the value, so a partial sum is never shown as a total. */
  burntFees: bigint | null;
  priorityFees: bigint | null;
}

export interface FinalizedReward {
  block: ListBlock;
  rewards: NonNullable<ListBlock["rewards"]>;
}

/**
 * Finalized blocks with reward data, newest first. Finalized blocks do not
 * change, so neither do their sums. Only heights within `span` of the newest
 * block count: blocks restored from an earlier visit can be much older.
 */
export function finalizedRewards(blocks: readonly ListBlock[], span: number): FinalizedReward[] {
  const top = blocks.reduce((m, b) => Math.max(m, b.height), 0);
  return blocks
    .flatMap((block) => (block.height > top - span && block.finalized && block.enriched && block.rewards ? [{ block, rewards: block.rewards }] : []))
    .sort((a, b) => b.block.height - a.block.height);
}

export function rewardTotals(list: readonly FinalizedReward[]): RewardTotals | null {
  if (!list.length) return null;
  const heights = list.map((x) => x.block.height);
  const [from, to] = [Math.min(...heights), Math.max(...heights)];
  const t: RewardTotals = { count: list.length, from, to, missing: to - from + 1 - list.length, newBlock: 0n, proof: 0n, finalization: 0n, burnt: 0n, paidOut: 0n, gross: 0n, burntFees: 0n, priorityFees: 0n };
  const add = (a: bigint | null, b: bigint | null) => (a == null || b == null ? null : a + b);
  for (const { rewards: r } of list) {
    t.newBlock += r.newBlockReward;
    t.proof += r.proofReward;
    t.finalization += r.finalizationReward;
    t.burnt += r.burntReward;
    t.paidOut += r.paidOut;
    t.gross += r.grossAllocation;
    t.burntFees = add(t.burntFees, r.burntFees);
    t.priorityFees = add(t.priorityFees, r.priorityFees);
  }
  return t;
}

/** Share of the gross allocation in hundredths of a percent, truncated. For display only. */
export const basisPoints = (part: bigint, whole: bigint): number => (whole > 0n ? Number((part * 10_000n) / whole) : 0);
