import { describe, expect, it } from "vitest";
import { ArrivalTracker, classify, expectedRates, parseDrainSeconds, parseMinutes, startLoop, type Clock, type Observation, type Observer } from "../lib/observe.ts";

/** Deterministic clock: time only moves when the test advances it. */
class FakeClock implements Clock {
  t = 0;
  private timers: { at: number; resolve: () => void; signal?: AbortSignal }[] = [];
  now = () => this.t;
  sleep = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      const timer = { at: this.t + Math.max(0, ms), resolve, ...(signal ? { signal } : {}) };
      this.timers.push(timer);
      signal?.addEventListener("abort", () => {
        this.timers = this.timers.filter((x) => x !== timer);
        resolve();
      });
    });
  /** Advance in 1 ms steps' worth of timers, letting promise chains run between them. */
  async advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      await flush();
      const next = this.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.t = next.at;
      this.timers = this.timers.filter((x) => x !== next);
      next.resolve();
    }
    this.t = end;
    await flush();
  }
}
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe("E. --minutes and --drain-seconds validation", () => {
  it("accepts sensible values and defaults", () => {
    expect(parseMinutes(undefined)).toBe(6);
    expect(parseMinutes("6")).toBe(6);
    expect(parseMinutes("0.5")).toBe(0.5);
    expect(parseMinutes(" 12.5 ")).toBe(12.5);
    expect(parseDrainSeconds(undefined)).toBe(105);
    expect(parseDrainSeconds("0")).toBe(0);
  });
  it.each([
    ["", /needs a value/],
    ["--out", /needs a value/],
    ["abc", /plain number/],
    ["6min", /plain number/],
    ["0x10", /plain number/],
    ["NaN", /plain number/],
    ["Infinity", /plain number/],
    ["1e400", /finite/],
    ["0", /greater than 0/],
    ["-3", /greater than 0/],
    ["0.1", /from 0.5 to 60/],
    ["61", /from 0.5 to 60 \(a longer run/],
    ["100000", /from 0.5 to 60/],
  ])("rejects --minutes %j", (raw, msg) => {
    expect(() => parseMinutes(raw)).toThrow(msg);
  });
  it("rejects bad --drain-seconds", () => {
    expect(() => parseDrainSeconds("-1")).toThrow(/greater than 0/);
    expect(() => parseDrainSeconds("301")).toThrow(/from 0 to 300/);
    expect(() => parseDrainSeconds("soon")).toThrow(/plain number/);
  });
});

describe("C. polling loop never overlaps", () => {
  it("a slow cycle delays the next one; the interval is the gap after completion", async () => {
    const clock = new FakeClock();
    let running = 0;
    let maxRunning = 0;
    const loop = startLoop(
      async () => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        await clock.sleep(25_000); // slower than the 10 s interval
        running--;
      },
      10_000,
      { clock },
    );
    await clock.advance(200_000);
    const stopped = loop.stop(); // waits for the cycle in progress…
    await clock.advance(30_000); // …which needs the clock to move
    await stopped;
    expect(maxRunning).toBe(1);
    expect(loop.cycles).toBeGreaterThanOrEqual(5);
    const h = loop.history;
    for (let i = 1; i < h.length; i++) expect(h[i]!.start - h[i - 1]!.end).toBeGreaterThanOrEqual(10_000);
  });
  it("errors do not stop the loop, and stop() waits for the cycle in progress", async () => {
    const clock = new FakeClock();
    const errors: unknown[] = [];
    let n = 0;
    let finished = false;
    const loop = startLoop(
      async () => {
        n++;
        if (n === 1) throw new Error("boom");
        await clock.sleep(5_000);
        finished = true;
      },
      10_000,
      { clock, onError: (e) => errors.push(e) },
    );
    await clock.advance(22_000); // cycle 1 throws at 10 s; cycle 2 starts at 20 s and is mid-way
    expect(errors).toHaveLength(1);
    const stopped = loop.stop();
    await clock.advance(5_000);
    await stopped;
    expect(finished).toBe(true);
    const cycles = loop.cycles;
    await clock.advance(60_000);
    expect(loop.cycles).toBe(cycles); // no cycles after stop
  });
});

/** Observer that checks at +5/+15/+30/+60/+90 s and is enriched at `enrichAt` s (or never). */
function makeObserver(clock: FakeClock, enrichAt: (h: number) => number | null, failAt: (h: number, off: number) => boolean = () => false): Observer {
  const OFFSETS = [5_000, 15_000, 30_000, 60_000, 90_000];
  return async ({ height, source, seenAt, signal }) => {
    const checks: { ok: boolean; enriched: boolean }[] = [];
    for (const off of OFFSETS) {
      await clock.sleep(seenAt + off - clock.now(), signal);
      if (signal.aborted) break;
      const ok = !failAt(height, off);
      const e = enrichAt(height);
      const enriched = ok && e != null && clock.now() - seenAt >= e * 1000;
      checks.push({ ok, enriched });
      if (enriched) break;
    }
    const interrupted = signal.aborted && !checks.some((c) => c.enriched);
    const c = classify(checks, OFFSETS.length, interrupted);
    const o: Observation = { height, source, seenAt, outcome: c.outcome, checksDone: checks.filter((x) => x.ok).length, checksPlanned: OFFSETS.length };
    if (c.reason) o.reason = c.reason;
    return o;
  };
}

describe("A. no permanent tracking cap", () => {
  it("keeps observing new blocks for the whole run (the old probe stopped at 12)", async () => {
    const clock = new FakeClock();
    const t = new ArrivalTracker(makeObserver(clock, () => 20), { maxConcurrent: 12, maxQueued: 24, clock });
    // 40 blocks, one every 10 s (≈ 6.7 min)
    for (let h = 1; h <= 40; h++) {
      expect(t.offer(h, "push")).toBe("started");
      await clock.advance(10_000);
    }
    await clock.advance(120_000);
    const d = await t.drain(105_000);
    expect(d.timedOut).toBe(false);
    expect(t.results).toHaveLength(40);
    expect(t.outcomes()).toEqual({ enriched: 40, not_enriched: 0, incomplete: 0 });
    expect(t.stats.droppedQueueFull).toEqual([]);
  });
  it("bounds concurrency, queues the excess and records drops explicitly", async () => {
    const clock = new FakeClock();
    const t = new ArrivalTracker(makeObserver(clock, () => null), { maxConcurrent: 2, maxQueued: 1, clock });
    expect([1, 2, 3, 4].map((h) => t.offer(h, "poll"))).toEqual(["started", "started", "queued", "dropped"]);
    expect(t.offer(2, "push")).toBe("duplicate");
    expect(t.stats.droppedQueueFull).toEqual([{ height: 4, at: 0 }]);
    expect(t.inFlightCount).toBe(2);
    await clock.advance(91_000); // 1 and 2 finish; 3 starts from the queue
    // 3 was seen at 0 s, so its checks are already due: it runs them straight away.
    expect(t.results.map((r) => r.height).sort()).toEqual([1, 2, 3]);
    expect(t.stats.maxInFlightSeen).toBe(2);
    expect(t.stats.started).toBe(3);
  });
});

describe("B. draining and outcome classification", () => {
  it("waits for outstanding observations, including their 90 s checks, before reporting", async () => {
    const clock = new FakeClock();
    const t = new ArrivalTracker(makeObserver(clock, () => null), { maxConcurrent: 12, maxQueued: 24, clock });
    t.offer(10, "push");
    await clock.advance(20_000); // window ends 20 s after the arrival
    const drained = t.drain(105_000);
    expect(t.offer(11, "push")).toBe("closed"); // no new arrivals after the deadline
    expect(t.stats.afterClose).toBe(1);
    await clock.advance(75_000);
    const d = await drained;
    expect(d).toEqual({ timedOut: false, waitedMs: 70_000 });
    expect(t.results).toEqual([expect.objectContaining({ height: 10, outcome: "not_enriched", checksDone: 5, checksPlanned: 5 })]);
  });
  it("an observation cut short by the drain limit is incomplete, never 'not enriched'", async () => {
    const clock = new FakeClock();
    const t = new ArrivalTracker(makeObserver(clock, () => null), { maxConcurrent: 12, maxQueued: 24, clock });
    t.offer(20, "push");
    await clock.advance(20_000);
    const drained = t.drain(30_000); // the +60 and +90 s checks cannot run
    await clock.advance(30_000);
    const d = await drained;
    expect(d.timedOut).toBe(true);
    expect(t.results[0]).toMatchObject({ height: 20, outcome: "incomplete", checksDone: 3, checksPlanned: 5 });
    expect(t.results[0]!.reason).toMatch(/run ended after 3 of 5 checks/);
  });
  it("queued arrivals not started by the deadline are recorded as dropped at close", async () => {
    const clock = new FakeClock();
    const t = new ArrivalTracker(makeObserver(clock, () => 1), { maxConcurrent: 1, maxQueued: 5, clock });
    t.offer(1, "push");
    t.offer(2, "push");
    t.offer(3, "push");
    const drained = t.drain(10_000);
    await clock.advance(10_000);
    await drained;
    expect(t.stats.droppedAtClose.map((x) => x.height)).toEqual([2, 3]);
    expect(t.results.map((r) => [r.height, r.outcome])).toEqual([[1, "enriched"]]);
  });
  it("failed checks make an observation incomplete, not 'not enriched'", async () => {
    const clock = new FakeClock();
    const t = new ArrivalTracker(
      makeObserver(clock, () => null, (_h, off) => off === 30_000),
      { maxConcurrent: 2, maxQueued: 2, clock },
    );
    t.offer(5, "push");
    await clock.advance(95_000);
    await t.drain(0);
    expect(t.results[0]).toMatchObject({ outcome: "incomplete", checksDone: 4, reason: "1 check failed" });
  });
  it("classify(): the three outcomes", () => {
    const ok = (enriched: boolean) => ({ ok: true, enriched });
    expect(classify([ok(false), ok(true)], 5, false).outcome).toBe("enriched");
    expect(classify([ok(false), ok(true)], 5, true).outcome).toBe("enriched");
    expect(classify(Array(5).fill(ok(false)), 5, false).outcome).toBe("not_enriched");
    expect(classify(Array(3).fill(ok(false)), 5, true)).toEqual({ outcome: "incomplete", reason: "run ended after 3 of 5 checks" });
    expect(classify([...Array(4).fill(ok(false)), { ok: false, enriched: false }], 5, false)).toEqual({ outcome: "incomplete", reason: "1 check failed" });
  });
  it("an observer that throws is recorded as incomplete", async () => {
    const t = new ArrivalTracker(
      async () => {
        throw new Error("bad");
      },
      { maxConcurrent: 1, maxQueued: 0 },
    );
    t.offer(1, "push");
    await t.drain(1_000);
    expect(t.results[0]).toMatchObject({ outcome: "incomplete", reason: "observer failed: bad" });
  });
});

describe("D. request budget", () => {
  it("documents the steady-state rates the probe header states", () => {
    const r = expectedRates({ blocksPerMin: 6, enrichChecksPerBlock: 5, finalityIntervalS: 10, bsFinalityEvery: 3, retries: 1 });
    expect(r.rpcPerMin).toBe(14);
    expect(r.blockscoutPerMin).toBe(34);
    expect(r.rpcWorstWithRetries).toBe(28);
    expect(r.blockscoutWorstWithRetries).toBe(68);
    // Well under Blockscout's 300 per ~60 s window, even in the worst case.
    expect(r.blockscoutWorstWithRetries).toBeLessThan(300);
  });
});
