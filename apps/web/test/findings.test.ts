import { describe, expect, it } from "vitest";
import { DEPTH_RULE, unfinalizedDepth } from "@/lib/depth";
import { HOLE_DEPTH, placeholderBlock, windowHoles } from "@/lib/live/store";

const NOW = 1_000_000;

describe("finding 4: unfinalized depth only from current readings", () => {
  it("both recent and close together: head − finalized", () => {
    expect(unfinalizedDepth(102, NOW - 2_000, 100, NOW - 6_000, NOW)).toEqual({ value: 2, reason: null });
  });
  it("finalized stuck while the head keeps moving (the '6' case): unknown", () => {
    expect(unfinalizedDepth(106, NOW - 1_000, 100, NOW - 40_000, NOW)).toEqual({ value: null, reason: "stale" });
  });
  it("head stale while finalized catches up (the '0' case): unknown", () => {
    expect(unfinalizedDepth(100, NOW - 30_000, 100, NOW - 3_000, NOW)).toEqual({ value: null, reason: "stale" });
  });
  it("readings further apart than one finalized poll: unknown", () => {
    expect(unfinalizedDepth(103, NOW - 1_000, 100, NOW - 1_000 - DEPTH_RULE.maxSkewMs - 1, NOW).reason).toBe("stale");
  });
  it("nothing read yet: loading, not stale", () => {
    expect(unfinalizedDepth(undefined, 0, 100, NOW, NOW)).toEqual({ value: null, reason: "loading" });
  });
  it("never negative", () => {
    expect(unfinalizedDepth(99, NOW, 100, NOW, NOW).value).toBe(0);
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
