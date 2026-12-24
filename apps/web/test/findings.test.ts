import { describe, expect, it } from "vitest";
import { DEPTH_MAX_AGE_MS, unfinalizedDepth } from "@/lib/depth";
import { HOLE_DEPTH, placeholderBlock, windowHoles } from "@/lib/live/store";

const NOW = 1_000_000;

describe("finding 4: unfinalized depth from one RPC reading", () => {
  const r = { finalized: 100, head: 102 };
  it("head − finalized of the same reading", () => {
    expect(unfinalizedDepth(r, NOW - 2_000, NOW)).toEqual({ value: 2, reason: null });
  });
  it("a quiet spell between blocks is not an outage: shown until the reading itself is old", () => {
    expect(unfinalizedDepth(r, NOW - DEPTH_MAX_AGE_MS, NOW).value).toBe(2);
    expect(unfinalizedDepth(r, NOW - DEPTH_MAX_AGE_MS - 1, NOW)).toEqual({ value: null, reason: "stale" });
  });
  it("nothing read yet, or a reading without its head: loading, not a guess", () => {
    expect(unfinalizedDepth(undefined, 0, NOW)).toEqual({ value: null, reason: "loading" });
    expect(unfinalizedDepth({ finalized: 100, head: null }, NOW, NOW)).toEqual({ value: null, reason: "loading" });
  });
  it("never negative", () => {
    expect(unfinalizedDepth({ finalized: 100, head: 99 }, NOW, NOW).value).toBe(0);
  });
});

describe("finding 5: holes from out-of-order indexing", () => {
  it("a height missing between listed ones is a hole", () => {
    expect(windowHoles([110, 109, 107, 106, 104])).toEqual([108, 105]);
  });
  it("heights below the lowest listed block are backfill, not holes", () => {
    expect(windowHoles([110, 109])).toEqual([]);
  });
  it("only the newest heights are checked", () => {
    const hs = [1000, ...Array.from({ length: 200 }, (_, i) => 999 - i).filter((h) => h !== 900)];
    expect(windowHoles(hs)).toEqual([]);
    expect(HOLE_DEPTH).toBe(60);
  });
  it("placeholder rows carry height and finality only", () => {
    const p = placeholderBlock(105, 106, 5);
    expect(p).toMatchObject({ height: 105, indexing: true, finalized: true, enriched: false, difficulty: null, rewards: null, lifecycle: "finalized" });
  });
});
