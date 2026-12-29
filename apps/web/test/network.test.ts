import { describe, expect, it } from "vitest";
import type { RawBsBlock } from "@qms-pouw/qms-data";
import { finalityView } from "@/lib/finality";
import { toListBlock } from "@/lib/live/store";
import { basisPoints, finalizedRewards, rewardTotals } from "@/lib/rewards";

/** Three consecutive blocks as Blockscout reported them live on 29 Dec 2026 (247,572 to 247,574). */
const LIVE = [
  { height: 247572, miner: "34503050554000000000", proof: "0", burnt: "0", bf: "707560", pf: "10878643825840" },
  { height: 247573, miner: "34503048561000000000", proof: "4929007079000000000", burnt: "24645035401000000000", bf: "31737923", pf: "431154281972614" },
  { height: 247574, miner: "34503046568000000000", proof: "2464503326000000000", burnt: "12322516632000000000", bf: "7706608", pf: "99863885314716" },
];
const raw = (b: (typeof LIVE)[number], o: Partial<RawBsBlock> = {}) =>
  ({
    height: b.height,
    hash: `0x${b.height.toString(16).padStart(64, "0")}`,
    timestamp: "2026-12-29T05:55:00.000000Z",
    miner: { hash: "0x0000000000000000000000000000000000000103" },
    difficulty: "7380",
    nonce: "0x0000000000000547",
    finality: "finalized",
    reward_breakdown: { miner: b.miner, finalization_proof: b.proof, finalization: "0", burnt: b.burnt },
    burnt_fees: b.bf,
    priority_fee: b.pf,
    gas_used: "21000",
    gas_limit: "30000000",
    transactions_count: 1,
    ...o,
  }) as RawBsBlock;
const list = (raws: RawBsBlock[], finalized: number | null) => raws.map((r) => toListBlock({ raw: r, firstSeenMs: 0, seenUnfinalized: false, replacedHash: null, replacedAtMs: null, fromCache: false }, finalized));
const totals = (raws: RawBsBlock[], finalized: number | null) => rewardTotals(finalizedRewards(list(raws, finalized), 500));

describe("reward totals", () => {
  it("adds real live values exactly, with rewards and fees over the same blocks", () => {
    const t = totals(LIVE.map((b) => raw(b)), 247574)!;
    expect(t).toEqual({
      count: 3,
      from: 247572,
      to: 247574,
      missing: 0,
      newBlock: 103509145683000000000n,
      proof: 7393510405000000000n,
      finalization: 0n,
      burnt: 36967552033000000000n,
      paidOut: 110902656088000000000n,
      gross: 147870208121000000000n,
      burntFees: 40152091n,
      priorityFees: 541896811113170n,
    });
  });
  it("counts finalized blocks only, newest first", () => {
    const l = finalizedRewards(list(LIVE.map((b) => raw(b)), 247573), 500);
    expect(l.map((x) => x.block.height)).toEqual([247573, 247572]);
  });
  it("nothing is counted while finality is unknown", () => {
    expect(totals(LIVE.map((b) => raw(b)), null)).toBeNull();
  });
  it("a block without reward data is left out and reported as missing", () => {
    const t = totals([raw(LIVE[0]!), raw(LIVE[1]!, { reward_breakdown: null, difficulty: "0" }), raw(LIVE[2]!)], 247574)!;
    expect(t).toMatchObject({ count: 2, missing: 1, from: 247572, to: 247574, proof: 2464503326000000000n });
  });
  it("one missing fee makes that total unavailable, never a partial sum", () => {
    const t = totals([raw(LIVE[0]!), raw(LIVE[1]!, { burnt_fees: null } as Partial<RawBsBlock>)], 247574)!;
    expect(t.burntFees).toBeNull();
    expect(t.priorityFees).toBe(442032925798454n);
  });
  it("leaves out old blocks restored from an earlier visit", () => {
    const old = raw({ ...LIVE[0]!, height: 240000 });
    expect(totals([old, ...LIVE.map((b) => raw(b))], 247574)).toMatchObject({ count: 3, from: 247572, missing: 0 });
  });
  it("shares are truncated and safe for zero", () => {
    expect([basisPoints(1n, 3n), basisPoints(0n, 0n), basisPoints(5n, 5n)]).toEqual([3333, 0, 10000]);
  });
});

describe("finality view", () => {
  const at = 1_000_000;
  it("fresh reading: heights, distances and the blocks still waiting", () => {
    const v = finalityView({ head: 103, safe: 102, finalized: 101 }, at, at + 9_000);
    expect(v).toMatchObject({ stale: false, ageS: 9, ordered: true, head: { height: 103, behind: 0 }, safe: { height: 102, behind: 1 }, finalized: { height: 101, behind: 2 }, awaiting: [103, 102], awaitingCount: 2 });
  });
  it("old reading: heights stay, every distance is dropped", () => {
    const v = finalityView({ head: 103, safe: 102, finalized: 101 }, at, at + 26_000);
    expect(v).toMatchObject({ stale: true, finalized: { height: 101, behind: null }, safe: { height: 102, behind: null }, awaiting: [], awaitingCount: null });
  });
  it("an unanswered tag is unknown, not zero", () => {
    expect(finalityView({ head: 103, safe: null, finalized: 101 }, at, at)).toMatchObject({ safe: { height: null, behind: null }, awaitingCount: 2, ordered: true });
    expect(finalityView({ head: 103, safe: 102, finalized: null }, at, at)).toMatchObject({ finalized: { height: null, behind: null }, awaiting: [], awaitingCount: null });
  });
  it("flags an unusual order and never shows a negative distance", () => {
    expect(finalityView({ head: 100, safe: 99, finalized: 101 }, at, at)).toMatchObject({ ordered: false, finalized: { behind: 0 } });
  });
  it("caps a long list but keeps the count", () => {
    const v = finalityView({ head: 500, safe: 100, finalized: 100 }, at, at);
    expect([v.awaiting.length, v.awaitingCount]).toEqual([12, 400]);
  });
});
