import { beforeEach, describe, expect, it } from "vitest";
import type { RawBsBlock } from "@qms-pouw/qms-data";
import { toListBlock, useLive } from "@/lib/live/store";
import { LAG_MIN_SAMPLES, allocationSeries, difficultySeries, median, windowCaption, windowInfo } from "@/lib/series";

const GWEI = 10n ** 9n;
function bs(height: number, o: Partial<RawBsBlock> & { enriched?: boolean; ts?: string } = {}): RawBsBlock {
  const enriched = o.enriched ?? true;
  return {
    height,
    hash: `0x${height.toString(16).padStart(64, "0")}`,
    timestamp: o.ts ?? new Date(Date.now() - 30_000).toISOString(),
    miner: { hash: "0x0000000000000000000000000000000000000101" },
    difficulty: enriched ? "7385" : "0",
    nonce: enriched ? "0x0000000000000547" : "0x0000000000000000",
    finality: "unfinalized",
    reward_breakdown: enriched ? { miner: String(34_637_296_000n * GWEI), finalization_proof: String(2_474_092_000n * GWEI), finalization: "0", burnt: String(12_370_460_000n * GWEI) } : null,
    burnt_fees: "0",
    priority_fee: "0",
    transaction_fees: "0",
    base_fee_per_gas: "7",
    gas_used: "21000",
    gas_limit: "30000000",
    transactions_count: 1,
    ...o,
  } as RawBsBlock;
}

beforeEach(() => useLive.setState({ blocks: {}, lags: [], version: 0 }));

describe("recent-window store", () => {
  it("merges pages, keeps first-seen time, and flags a replaced block", () => {
    const s = useLive.getState();
    s.mergeBlocks([bs(10), bs(9)], 8);
    const first = useLive.getState().blocks[10]!.firstSeenMs;
    expect(useLive.getState().blocks[10]!.seenUnfinalized).toBe(true);
    s.mergeBlocks([{ ...bs(10), hash: "0x" + "f".repeat(64) }], 8);
    const e = useLive.getState().blocks[10]!;
    expect(e.firstSeenMs).toBe(first);
    expect(e.replacedHash).toBe(bs(10).hash);
    expect(e.replacedAtMs).not.toBeNull();
  });

  it("cache entries never overwrite fresh data", () => {
    const s = useLive.getState();
    s.mergeBlocks([bs(5, { enriched: false })], null);
    s.mergeBlocks([bs(5)], null, { fromCache: true });
    expect(useLive.getState().blocks[5]!.raw.reward_breakdown).toBeNull();
  });

  it("caps the window at 500 blocks (+ slack)", () => {
    const items = Array.from({ length: 600 }, (_, i) => bs(i + 1));
    useLive.getState().mergeBlocks(items, 0);
    const hs = Object.keys(useLive.getState().blocks).map(Number);
    expect(hs.length).toBe(520);
    expect(Math.min(...hs)).toBe(81);
  });

  it("measures finality lag only for blocks seen unfinalized", () => {
    const s = useLive.getState();
    s.mergeBlocks([bs(100, { ts: new Date(Date.now() - 25_000).toISOString() })], 99); // seen unfinalized
    s.mergeBlocks([bs(98)], 99); // already finalized when seen
    const samples = s.recordFinalized(97, 100);
    expect(samples.map((x) => x.height)).toEqual([100]);
    expect(samples[0]!.lagMs).toBeGreaterThanOrEqual(25_000);
  });

  it("list view: lifecycle and finality come from the RPC finalized height", () => {
    useLive.getState().mergeBlocks([bs(20), bs(21, { enriched: false })], null);
    const b = useLive.getState().blocks;
    expect(toListBlock(b[20]!, 20)).toMatchObject({ lifecycle: "finalized", finalized: true, finalityKnown: true });
    expect(toListBlock(b[21]!, 20)).toMatchObject({ lifecycle: "produced", enriched: false, difficulty: null, rewards: null });
    expect(toListBlock(b[20]!, null)).toMatchObject({ finalityKnown: false, lifecycle: "enriched" });
  });
});

describe("tile series", () => {
  const list = () => {
    useLive.getState().mergeBlocks([bs(1), bs(2, { enriched: false }), bs(3)], 3);
    return Object.values(useLive.getState().blocks).map((e) => toListBlock(e, 3));
  };
  it("difficulty: pending blocks are gaps", () => {
    const d = difficultySeries(list());
    expect(d.map((p) => p.y)).toEqual([7385, null, 7385]);
  });
  it("allocation: cumulative in BigInt, exact values kept", () => {
    const a = allocationSeries(list());
    const paid = (34_637_296_000n + 2_474_092_000n) * GWEI * 2n;
    expect(a.totalPaid).toBe(paid);
    expect(a.totalBurnt).toBe(12_370_460_000n * GWEI * 2n);
    expect(a.paid[1]!.y).toBeNull();
    expect(a.paid[2]!.exact).toBe(paid.toString());
  });
  it("caption and median", () => {
    expect(windowCaption(windowInfo(list()), 4)).toBe("Last 3 blocks · heights 1–3 · updated 4 s ago");
    expect(windowCaption(windowInfo([]), null)).toBe("No blocks loaded yet");
    expect(median([30, 10, 20])).toBe(20);
    expect(median([10, 20])).toBe(15);
    expect(median([])).toBeNull();
    expect(LAG_MIN_SAMPLES).toBe(3);
  });
});
