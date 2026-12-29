import { describe, expect, it } from "vitest";
import { MAX_AFTER_CLOSE, ArrivalTracker, checkRewardsPage, classify, endWindow, expectedRates, parseDrainSeconds, parseMinutes, startLoop, type Clock, type Observation, type Observer } from "../lib/observe.ts";
import { QMS_TESTNET_2, connectBlockSocket, type SocketLike } from "../../../packages/qms-data/src/index.ts";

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
    expect(t.stats.droppedQueueFull).toEqual([{ height: 4, at: 0, source: "poll" }]);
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
    expect(d).toEqual({ timedOut: false, waitedMs: 70_000, abandoned: 0 });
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


describe("1. the drain is hard-bounded (second review)", () => {
  /** An observer that ignores its stop signal and never finishes on its own (a hung request). */
  function hangingObserver() {
    const pending: ((o: Observation) => void)[] = [];
    const observer: Observer = ({ height, source, seenAt }) => new Promise<Observation>((resolve) => pending.push((o) => resolve({ ...o, height, source, seenAt })));
    return { observer, pending };
  }

  it("returns by graceMs + abortGraceMs even if an observer never resolves, and records it as incomplete", async () => {
    const clock = new FakeClock();
    const { observer, pending } = hangingObserver();
    const t = new ArrivalTracker(observer, { maxConcurrent: 4, maxQueued: 4, clock });
    t.offer(7, "push");
    let done = false;
    const drained = t.drain(30_000, { abortGraceMs: 5_000 }).then((d) => {
      done = true;
      return d;
    });
    await clock.advance(34_999);
    expect(done).toBe(false);
    await clock.advance(1);
    expect(done).toBe(true);
    const d = await drained;
    expect(d).toEqual({ timedOut: true, waitedMs: 35_000, abandoned: 1 });
    expect(t.stats.abandoned).toBe(1);
    expect(t.results).toHaveLength(1);
    expect(t.results[0]).toMatchObject({ height: 7, outcome: "incomplete" });
    expect(t.results[0]!.reason).toMatch(/abandoned/);
    // A late answer from the hung observer is discarded, not counted twice or as a completed measurement.
    pending[0]!({ height: 7, source: "push", seenAt: 0, outcome: "not_enriched", checksDone: 5, checksPlanned: 5 });
    await flush();
    expect(t.results).toHaveLength(1);
    expect(t.outcomes()).toEqual({ enriched: 0, not_enriched: 0, incomplete: 1 });
  });

  it("accounts for every unfinished observation: well-behaved ones stop, hung ones are abandoned", async () => {
    const clock = new FakeClock();
    const hung = hangingObserver();
    const good = makeObserver(clock, () => null);
    const t = new ArrivalTracker((ctx) => (ctx.height % 2 ? hung.observer(ctx) : good(ctx)), { maxConcurrent: 8, maxQueued: 0, clock });
    for (const h of [1, 2, 3, 4]) t.offer(h, "poll");
    await clock.advance(20_000);
    const drained = t.drain(10_000, { abortGraceMs: 2_000 });
    await clock.advance(12_000);
    const d = await drained;
    expect(d.abandoned).toBe(2);
    expect(t.results).toHaveLength(4);
    expect(t.results.every((r) => r.outcome === "incomplete")).toBe(true);
    const byHeight = Object.fromEntries(t.results.map((r) => [r.height, r.reason]));
    expect(byHeight[2]).toMatch(/run ended after 3 of 5 checks/);
    expect(byHeight[1]).toMatch(/abandoned/);
  });

  it("the polling loop's stop() is bounded too, and the cycle receives the stop signal", async () => {
    const clock = new FakeClock();
    let sawAbort = false;
    const loop = startLoop(
      (signal) =>
        new Promise<void>(() => {
          signal.addEventListener("abort", () => (sawAbort = true));
        }),
      10_000,
      { clock, runImmediately: true },
    );
    await clock.advance(1_000);
    const stopped = loop.stop(5_000);
    await clock.advance(5_000);
    expect(await stopped).toEqual({ timedOut: true });
    expect(sawAbort).toBe(true);
  });
});

describe("8. counts by source", () => {
  it("keeps push and poll offers, duplicates and drops apart", async () => {
    const clock = new FakeClock();
    const t = new ArrivalTracker(makeObserver(clock, () => 1), { maxConcurrent: 1, maxQueued: 1, clock });
    t.offer(1, "push"); // started
    t.offer(2, "poll"); // queued
    t.offer(3, "push"); // dropped, queue full
    t.offer(1, "poll"); // duplicate seen by polling
    t.offer(3, "push"); // duplicate (already dropped)
    expect(t.stats.offeredBySource).toEqual({ push: 2, poll: 1 });
    expect(t.stats.duplicatesBySource).toEqual({ push: 1, poll: 1 });
    expect(t.stats.droppedQueueFull).toEqual([{ height: 3, at: 0, source: "push" }]);
    const drained = t.drain(0, { abortGraceMs: 1_000 });
    await clock.advance(1_000);
    await drained;
    expect(t.stats.droppedAtClose).toEqual([{ height: 2, at: 0, source: "poll" }]);
  });
});

describe("7. rewards sample page check", () => {
  const range = (top: number, n: number) => Array.from({ length: n }, (_, i) => top - i);
  it("the intended page: newest first, starting at the finalized height", () => {
    const r = checkRewardsPage({ finalized: 203717, requestedBlockNumber: 203718, pageHeights: range(203717, 50) });
    expect(r).toMatchObject({ ok: true, top: 203717, bottom: 203668, count: 50, contiguous: true, aboveFinalized: 0, problems: [], notes: [] });
  });
  it("fails if the parameter were not a 'below N' cursor (heights above finalized come back)", () => {
    const r = checkRewardsPage({ finalized: 100, requestedBlockNumber: 101, pageHeights: range(150, 50) });
    expect(r.ok).toBe(false);
    expect(r.problems.join()).toMatch(/above finalized 100/);
  });
  it("fails on an ascending or empty page", () => {
    expect(checkRewardsPage({ finalized: 100, requestedBlockNumber: 101, pageHeights: [90, 91, 92] }).ok).toBe(false);
    expect(checkRewardsPage({ finalized: 100, requestedBlockNumber: 101, pageHeights: [] }).problems).toContain("page is empty");
  });
  it("fails a page that starts below finalized, even by one block", () => {
    for (const top of [99, 40]) {
      const r = checkRewardsPage({ finalized: 100, requestedBlockNumber: 101, pageHeights: range(top, 10) });
      expect(r.ok).toBe(false);
      expect(r.problems).toEqual([`page starts at ${top}, ${100 - top} below finalized 100`]);
    }
  });
  it("notes, without failing, a hole further down a page that starts at finalized", () => {
    const r = checkRewardsPage({ finalized: 100, requestedBlockNumber: 101, pageHeights: [100, 99, 97, 96] });
    expect(r).toMatchObject({ ok: true, problems: [], notes: ["heights have gaps"] });
  });
  it.each([NaN, Infinity, 99.5, -1])("fails a height that is not a whole number: %s", (x) => {
    expect(checkRewardsPage({ finalized: 100, requestedBlockNumber: 101, pageHeights: [100, x] })).toMatchObject({ ok: false, top: null, problems: [`page height is not a whole number: ${x}`] });
    expect(checkRewardsPage({ finalized: x, requestedBlockNumber: 101, pageHeights: [100] }).ok).toBe(false);
    expect(checkRewardsPage({ finalized: 100, requestedBlockNumber: x, pageHeights: [100] }).ok).toBe(false);
  });
});

describe("third review 1. intake closes at the deadline", () => {
  const LIMITS = { loopStopMs: 20_000, drainMs: 105_000, abortGraceMs: 5_000 };
  const idleLoop = (clock: Clock) => startLoop(async () => {}, 10_000, { clock });

  it("a push arrival while the polling loop is still stopping is excluded; accepted observations still drain", async () => {
    const clock = new FakeClock();
    const t = new ArrivalTracker(makeObserver(clock, () => 40), { maxConcurrent: 12, maxQueued: 24, clock });
    // A polling cycle that ignores its stop signal, so stopping the loop takes the full 20 s.
    const loop = startLoop(() => new Promise<void>(() => {}), 10_000, { clock, runImmediately: true });
    t.offer(100, "push");
    await clock.advance(10_000); // deadline
    const before = structuredClone(t.stats);
    const ended = endWindow({ tracker: t, closePushSource: () => {}, loop, ...LIMITS, onWindowEnd: () => {} });
    await clock.advance(5_000); // inside the loop's stop wait: the interval that used to stay open
    expect(t.offer(101, "push")).toBe("closed");
    await clock.advance(200_000);
    const r = await ended;
    expect(r.loopStop.timedOut).toBe(true);
    expect(r.drain).toMatchObject({ timedOut: false, abandoned: 0 });
    expect(t.results.map((x) => [x.height, x.outcome])).toEqual([[100, "enriched"]]);
    expect(t.stats.afterCloseArrivals).toEqual([{ height: 101, at: 15_000, source: "push" }]);
    // Nothing else moved, apart from block 100 completing.
    expect(t.stats).toEqual({ ...before, completed: 1, afterClose: 1, afterCloseArrivals: t.stats.afterCloseArrivals });
  });

  it("a polling cycle that finishes after the deadline cannot add its blocks", async () => {
    const clock = new FakeClock();
    const t = new ArrivalTracker(makeObserver(clock, () => 20), { maxConcurrent: 12, maxQueued: 24, clock });
    const loop = startLoop(
      async () => {
        await clock.sleep(8_000); // a slow head read, in progress at the deadline and deaf to the stop signal
        t.offer(201, "poll");
        t.offer(202, "poll");
      },
      10_000,
      { clock, runImmediately: true },
    );
    t.offer(200, "poll");
    await clock.advance(3_000); // deadline
    const ended = endWindow({ tracker: t, closePushSource: () => {}, loop, ...LIMITS, onWindowEnd: () => {} });
    await clock.advance(200_000);
    expect((await ended).loopStop.timedOut).toBe(false);
    expect(t.results.map((x) => [x.height, x.source, x.outcome])).toEqual([[200, "poll", "enriched"]]);
    expect(t.stats.offeredBySource).toEqual({ push: 0, poll: 1 });
    expect(t.stats.afterCloseArrivals.map((x) => [x.height, x.source])).toEqual([[201, "poll"], [202, "poll"]]);
  });

  it("order: intake is closed when the deadline is reported, before either source is stopped", async () => {
    const clock = new FakeClock();
    const t = new ArrivalTracker(makeObserver(clock, () => 1), { maxConcurrent: 1, maxQueued: 5, clock });
    t.offer(1, "push"); // started
    t.offer(2, "push"); // queued
    const log: unknown[] = [];
    const real = idleLoop(clock);
    const loop = {
      ...real,
      stop: (ms?: number) => {
        log.push("loop.stop");
        return real.stop(ms);
      },
    };
    const ended = endWindow({
      tracker: t,
      loop,
      ...LIMITS,
      onWindowEnd: (at) => log.push(["window_end", at, t.isClosed]),
      closePushSource: () => {
        log.push(["close", t.offer(3, "push")]); // a frame delivered while the socket closes
      },
    });
    // All of it has happened synchronously: no arrival can slip in between.
    expect(log).toEqual([["window_end", { inFlight: 1, queued: 1 }, true], ["close", "closed"], "loop.stop"]);
    await clock.advance(200_000);
    await ended;
    expect(t.stats.droppedAtClose.map((x) => x.height)).toEqual([2]);
    expect(t.results.map((x) => x.height)).toEqual([1]);
  });

  it("with the real socket client: frames still delivered while it closes are after-window arrivals", async () => {
    const clock = new FakeClock();
    const t = new ArrivalTracker(makeObserver(clock, () => 20), { maxConcurrent: 12, maxQueued: 24, clock });
    const ws: SocketLike = { readyState: 1, onopen: null, onclose: null, onerror: null, onmessage: null, send() {}, close() {} }; // no close event yet: the handshake is pending
    const sock = connectBlockSocket(QMS_TESTNET_2, { onNewBlock: (b) => t.offer(b.height, "push"), socketFactory: () => ws });
    const push = (height: number) => ws.onmessage!({ data: JSON.stringify([null, null, "blocks:new_block", "new_block", { block: { height } }]) });
    push(300);
    const ended = endWindow({ tracker: t, closePushSource: () => sock.close(), loop: idleLoop(clock), ...LIMITS, onWindowEnd: () => {} });
    push(301);
    await clock.advance(200_000);
    await ended;
    expect(t.results.map((x) => x.height)).toEqual([300]);
    expect(t.stats.afterCloseArrivals.map((x) => x.height)).toEqual([301]);
  });

  it("a push source that fails to close does not stop the loop from stopping or the tracker from draining", async () => {
    const clock = new FakeClock();
    const t = new ArrivalTracker(makeObserver(clock, () => 40), { maxConcurrent: 12, maxQueued: 24, clock });
    const loop = idleLoop(clock);
    t.offer(100, "push");
    const ended = endWindow({
      tracker: t,
      closePushSource: () => {
        throw new Error("socket is gone");
      },
      loop,
      ...LIMITS,
      onWindowEnd: () => {},
    });
    await clock.advance(200_000);
    expect(await ended).toMatchObject({ pushCloseError: "socket is gone", loopStop: { timedOut: false }, drain: { timedOut: false, abandoned: 0 } });
    expect(t.results.map((x) => [x.height, x.outcome])).toEqual([[100, "enriched"]]);
  });

  it("after-window arrivals are all counted, but only the first ones are kept", () => {
    const t = new ArrivalTracker(makeObserver(new FakeClock(), () => 1), { maxConcurrent: 1, maxQueued: 1, clock: new FakeClock() });
    t.closeIntake();
    for (let i = 0; i < MAX_AFTER_CLOSE + 50; i++) t.offer(i, "push");
    expect(t.stats.afterClose).toBe(MAX_AFTER_CLOSE + 50);
    expect(t.stats.afterCloseArrivals).toHaveLength(MAX_AFTER_CLOSE);
  });

  it("closeIntake() is idempotent, and drain() after it does not count queued blocks twice", async () => {
    const clock = new FakeClock();
    const t = new ArrivalTracker(makeObserver(clock, () => 1), { maxConcurrent: 1, maxQueued: 5, clock });
    t.offer(1, "push");
    t.offer(2, "poll");
    expect(t.closeIntake()).toEqual({ inFlight: 1, queued: 1 });
    expect(t.closeIntake()).toEqual({ inFlight: 1, queued: 0 });
    const drained = t.drain(10_000);
    await clock.advance(10_000);
    await drained;
    expect(t.stats.droppedAtClose).toHaveLength(1);
  });
});
