import { describe, expect, it } from "vitest";
import { QmsDataError, type RawBsBlock } from "@qms-pouw/qms-data";
import { INDEXING_DEPTH, awaitingIndex, explorerInterval, nearHead, type ExplorerPollInput } from "@/lib/blockRefetch";

const notFound = new QmsDataError("not_found", "blockscout", "GET /api/v2/blocks/9", "not found", { status: 404 });
const network = new QmsDataError("network", "blockscout", "GET /api/v2/blocks/9", "down");
const pending = { difficulty: "0", reward_breakdown: null, finality: "unfinalized" } as RawBsBlock;
const enriched = { difficulty: "7000", reward_breakdown: {}, finality: "unfinalized" } as unknown as RawBsBlock;
const at = (age: number, o: Partial<ExplorerPollInput> = {}) =>
  explorerInterval({ data: undefined, error: null, nearHead: true, firstMs: 1_000, finalSinceMs: null, now: 1_000 + age, ...o });

describe("Blockscout re-checks on a block page", () => {
  it("404 near the head: +3, +10, +20, +40, +60 s, then stops", () => {
    expect([200, 3_200, 10_200, 20_200, 40_200, 60_200].map((a) => at(a, { error: notFound }))).toEqual([2_800, 6_800, 9_800, 19_800, 19_800, false]);
  });
  it("no re-check for an old block, another error, or before the first answer", () => {
    expect(at(200, { error: notFound, nearHead: false })).toBe(false);
    expect(at(200, { error: network })).toBe(false);
    expect(at(200)).toBe(false);
  });
  it("unenriched keeps the approved schedule, then re-checks at 2 and 5 min", () => {
    expect([200, 10_200, 60_200, 120_200, 300_200].map((a) => at(a, { data: pending }))).toEqual([9_800, 9_800, 59_800, 179_800, false]);
  });
  it("enriched: refreshes finality only while it lags the RPC tag, for a minute", () => {
    expect(at(90_000, { data: enriched })).toBe(false);
    expect(at(90_000, { data: enriched, finalSinceMs: 90_000 })).toBe(10_000);
    expect(at(90_000, { data: { ...enriched, finality: "finalized" }, finalSinceMs: 90_000 })).toBe(false);
    expect(at(160_000, { data: enriched, finalSinceMs: 90_000 })).toBe(false);
  });
  it("shows 'waiting' only while re-checks remain", () => {
    expect(awaitingIndex(notFound, 41_000, true, 1_000)).toBe(true);
    expect(awaitingIndex(notFound, 61_100, true, 1_000)).toBe(false);
    expect(awaitingIndex(notFound, 2_000, false, 1_000)).toBe(false);
    expect(awaitingIndex(network, 2_000, true, 1_000)).toBe(false);
    expect([nearHead(100, null), nearHead(100, 100 + INDEXING_DEPTH), nearHead(100, 101 + INDEXING_DEPTH)]).toEqual([true, true, false]);
  });
});
