/**
 * Measurement mechanics for the live-check probe, kept apart from network
 * code so they can be tested with fake timers (tools/live-check/test).
 *
 *  - parseMinutes: strict validation of --minutes.
 *  - startLoop: self-scheduling poll loop; a cycle never overlaps the
 *    previous one, and the interval is the minimum gap between a completed
 *    cycle and the start of the next.
 *  - ArrivalTracker: observes every new block for the whole run with
 *    bounded concurrency (no permanent cap on how many are tracked),
 *    records anything it has to drop, and on shutdown stops accepting
 *    arrivals, drains outstanding observations and classifies each one as
 *    enriched / not enriched after all scheduled checks / incomplete.
 */

export const MINUTES_LIMITS = { min: 0.5, max: 60, default: 6 } as const;

/**
 * Parses a numeric command-line option. Throws a clear error for a missing
 * value, anything that is not a plain number, non-finite, out-of-range or
 * (unless `allowZero`) zero or negative values.
 */
export function parseBoundedNumber(raw: string | undefined, name: string, limits: { min: number; max: number; default: number; allowZero?: boolean; why?: string }): number {
  if (raw === undefined) return limits.default;
  const s = raw.trim();
  const range = `${limits.min} to ${limits.max}`;
  if (s === "" || s.startsWith("--")) throw new Error(`${name} needs a value (a number from ${range}).`);
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s)) throw new Error(`${name} must be a plain number from ${range}; got "${raw}".`);
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error(`${name} must be finite; got "${raw}".`);
  if (n < 0 || (n === 0 && !limits.allowZero)) throw new Error(`${name} must be greater than 0; got ${n}.`);
  if (n < limits.min || n > limits.max) throw new Error(`${name} must be from ${range}${limits.why ? ` (${limits.why})` : ""}; got ${n}.`);
  return n;
}

/** --minutes: the observation window. */
export const parseMinutes = (raw: string | undefined) =>
  parseBoundedNumber(raw, "--minutes", { ...MINUTES_LIMITS, why: "a longer run puts avoidable load on a public testnet" });

/** --drain-seconds: how long to wait for outstanding observations after the window. 0 disables waiting. */
export const parseDrainSeconds = (raw: string | undefined) => parseBoundedNumber(raw, "--drain-seconds", { min: 0, max: 300, default: 105, allowZero: true });

export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** Real clock. sleep() resolves early (without throwing) when the signal aborts. */
export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      const t = setTimeout(done, Math.max(0, ms));
      function done() {
        clearTimeout(t);
        signal?.removeEventListener("abort", done);
        resolve();
      }
      signal?.addEventListener("abort", done, { once: true });
    }),
};

export interface LoopHandle {
  /**
   * Stops scheduling and signals the cycle in progress to stop (the signal
   * passed to `fn`). Waits for that cycle at most `maxWaitMs` (default: no
   * limit); `timedOut` says the cycle was abandoned still running.
   */
  stop(maxWaitMs?: number): Promise<{ timedOut: boolean }>;
  readonly cycles: number;
  /** Start times and end times of each completed cycle (ms). */
  readonly history: readonly { start: number; end: number }[];
}

/**
 * Runs `fn`, waits `intervalMs` after it completes, runs it again… A slow
 * cycle delays the next one instead of overlapping it. Errors thrown by `fn`
 * are passed to `onError` and do not stop the loop.
 */
export function startLoop(fn: (signal: AbortSignal) => Promise<void>, intervalMs: number, opts: { clock?: Clock; onError?: (e: unknown) => void; runImmediately?: boolean } = {}): LoopHandle {
  const clock = opts.clock ?? realClock;
  const ac = new AbortController();
  const history: { start: number; end: number }[] = [];
  let current: Promise<void> | null = null;
  let cycles = 0;
  const run = async () => {
    if (!opts.runImmediately) await clock.sleep(intervalMs, ac.signal);
    while (!ac.signal.aborted) {
      const start = clock.now();
      current = (async () => {
        try {
          await fn(ac.signal);
        } catch (e) {
          opts.onError?.(e);
        }
      })();
      await current;
      current = null;
      cycles++;
      history.push({ start, end: clock.now() });
      if (ac.signal.aborted) break;
      await clock.sleep(intervalMs, ac.signal);
    }
  };
  const loop = run();
  return {
    async stop(maxWaitMs?: number) {
      ac.abort();
      if (maxWaitMs == null) {
        await loop;
        return { timedOut: false };
      }
      const limit = new AbortController();
      const timedOut = await Promise.race([loop.then(() => false), clock.sleep(maxWaitMs, limit.signal).then(() => true)]);
      limit.abort();
      return { timedOut };
    },
    get cycles() {
      return cycles;
    },
    get history() {
      return history;
    },
  };
}

// ---------------------------------------------------------------- arrivals

export type Outcome = "enriched" | "not_enriched" | "incomplete";

export interface Observation {
  height: number;
  source: "push" | "poll";
  /** When the probe learned of the block (ms). */
  seenAt: number;
  outcome: Outcome;
  /** Checks that returned an answer, and checks scheduled. */
  checksDone: number;
  checksPlanned: number;
  /** Why an observation is incomplete. */
  reason?: string;
  /** Free-form measurements from the observer (timestamps, hashes…). */
  data?: Record<string, unknown>;
}

export interface ObserveContext {
  height: number;
  source: "push" | "poll";
  seenAt: number;
  /** Aborted when the drain grace period ends: stop waiting and report what you have. */
  signal: AbortSignal;
}

export type Observer = (ctx: ObserveContext) => Promise<Observation>;

export type Source = "push" | "poll";
type Counts = Record<Source, number>;

export interface TrackerStats {
  /** Unique heights accepted for observation, and by source. */
  offered: number;
  offeredBySource: Counts;
  duplicates: number;
  started: number;
  completed: number;
  /** Repeat offers of a height already seen, by the source of the repeat. */
  duplicatesBySource: Counts;
  /** Arrivals refused because the queue was full (recorded with height, time and source). */
  droppedQueueFull: { height: number; at: number; source: Source }[];
  /** Arrivals still queued, never started, when the run ended. */
  droppedAtClose: { height: number; at: number; source: Source }[];
  /**
   * Observations that had not stopped when the drain's hard deadline passed
   * (they ignored the stop signal, or a request hung). Recorded as incomplete;
   * anything they report later is discarded.
   */
  abandoned: number;
  /**
   * Arrivals offered after intake closed (the observation deadline). Outside
   * the measurement: never observed, and in none of the counts above.
   */
  afterClose: number;
  /** The first `MAX_AFTER_CLOSE` of them; `afterClose` counts all. */
  afterCloseArrivals: { height: number; at: number; source: Source }[];
  maxInFlightSeen: number;
}

/** After-window arrivals kept with their details. */
export const MAX_AFTER_CLOSE = 100;

export class ArrivalTracker {
  readonly results: Observation[] = [];
  readonly stats: TrackerStats = {
    offered: 0,
    offeredBySource: { push: 0, poll: 0 },
    duplicates: 0,
    duplicatesBySource: { push: 0, poll: 0 },
    started: 0,
    completed: 0,
    droppedQueueFull: [],
    droppedAtClose: [],
    abandoned: 0,
    afterClose: 0,
    afterCloseArrivals: [],
    maxInFlightSeen: 0,
  };
  private seen = new Set<number>();
  private queue: { height: number; source: "push" | "poll"; seenAt: number }[] = [];
  private inFlight = new Map<Promise<void>, { height: number; source: Source; seenAt: number }>();
  /** Set at the drain's hard deadline: later results are discarded. */
  private sealed = false;
  private closed = false;
  private abort = new AbortController();

  constructor(
    private readonly observe: Observer,
    private readonly opts: { maxConcurrent: number; maxQueued: number; clock?: Clock },
  ) {
    if (!(opts.maxConcurrent >= 1) || !(opts.maxQueued >= 0)) throw new Error("ArrivalTracker: maxConcurrent ≥ 1 and maxQueued ≥ 0 required");
  }

  private get clock() {
    return this.opts.clock ?? realClock;
  }

  get inFlightCount() {
    return this.inFlight.size;
  }
  get queuedCount() {
    return this.queue.length;
  }
  get isClosed() {
    return this.closed;
  }

  /** A new block was seen. Starts, queues, ignores (duplicate / closed) or drops (queue full) it. */
  offer(height: number, source: "push" | "poll"): "started" | "queued" | "duplicate" | "dropped" | "closed" {
    if (this.closed) {
      this.stats.afterClose++;
      if (this.stats.afterCloseArrivals.length < MAX_AFTER_CLOSE) this.stats.afterCloseArrivals.push({ height, at: this.clock.now(), source });
      return "closed";
    }
    if (this.seen.has(height)) {
      this.stats.duplicates++;
      this.stats.duplicatesBySource[source]++;
      return "duplicate";
    }
    this.seen.add(height);
    this.stats.offered++;
    this.stats.offeredBySource[source]++;
    const item = { height, source, seenAt: this.clock.now() };
    if (this.inFlight.size < this.opts.maxConcurrent) {
      this.start(item);
      return "started";
    }
    if (this.queue.length < this.opts.maxQueued) {
      this.queue.push(item);
      return "queued";
    }
    this.stats.droppedQueueFull.push({ height, at: item.seenAt, source });
    return "dropped";
  }

  private start(item: { height: number; source: "push" | "poll"; seenAt: number }) {
    this.stats.started++;
    const p: Promise<void> = (async () => {
      let obs: Observation;
      try {
        obs = await this.observe({ ...item, signal: this.abort.signal });
      } catch (e) {
        obs = { ...item, outcome: "incomplete", checksDone: 0, checksPlanned: 0, reason: `observer failed: ${e instanceof Error ? e.message : String(e)}` };
      }
      if (this.sealed) return; // already recorded as abandoned
      this.results.push(obs);
      this.stats.completed++;
    })().finally(() => {
      this.inFlight.delete(p);
      const next = this.queue.shift();
      if (next && !this.closed) this.start(next);
      else if (next) this.queue.unshift(next);
    });
    this.inFlight.set(p, item);
    this.stats.maxInFlightSeen = Math.max(this.stats.maxInFlightSeen, this.inFlight.size);
  }

  /**
   * The observation deadline: from this call on, no arrival enters the
   * measurement. Synchronous, so nothing can arrive while it runs. Arrivals
   * still queued are recorded as dropped at close; observations in progress
   * carry on until drain(). Repeat calls do nothing.
   */
  closeIntake(): { inFlight: number; queued: number } {
    this.closed = true;
    const queued = this.queue.splice(0);
    for (const q of queued) this.stats.droppedAtClose.push({ height: q.height, at: q.seenAt, source: q.source });
    return { inFlight: this.inFlight.size, queued: queued.length };
  }

  /**
   * Waits for the observations in progress. Bounded: returns within
   * `graceMs + abortGraceMs` whatever the observers do.
   *  1. Close intake, if closeIntake() has not been called already.
   *  2. Wait up to `graceMs` for observations in progress to finish their
   *     scheduled checks.
   *  3. Then signal the rest to stop, so they report themselves incomplete,
   *     and wait up to `abortGraceMs` more for them to do so.
   *  4. Any still running are recorded as incomplete ("abandoned") and
   *     their later results are discarded.
   */
  async drain(graceMs: number, opts: { abortGraceMs?: number } = {}): Promise<{ timedOut: boolean; waitedMs: number; abandoned: number }> {
    const abortGraceMs = opts.abortGraceMs ?? 5_000;
    this.closeIntake();
    const t0 = this.clock.now();
    if (this.inFlight.size === 0) return { timedOut: false, waitedMs: 0, abandoned: 0 };
    const all = () => Promise.all([...this.inFlight.keys()]).then(() => false);
    const within = async (ms: number) => {
      const ac = new AbortController();
      const late = await Promise.race([all(), this.clock.sleep(ms, ac.signal).then(() => true)]);
      ac.abort();
      return late;
    };
    const timedOut = await within(graceMs);
    let abandoned = 0;
    if (timedOut) {
      this.abort.abort();
      if (await within(abortGraceMs)) {
        this.sealed = true;
        for (const item of this.inFlight.values()) {
          abandoned++;
          this.results.push({
            ...item,
            outcome: "incomplete",
            checksDone: 0,
            checksPlanned: 0,
            reason: `did not stop within ${Math.round(abortGraceMs / 1000)} s of the drain limit; abandoned (its checks are not counted)`,
          });
        }
        this.stats.abandoned = abandoned;
      }
    }
    return { timedOut, waitedMs: this.clock.now() - t0, abandoned };
  }

  /** Counts by outcome, for the summary. */
  outcomes(): Record<Outcome, number> {
    const c: Record<Outcome, number> = { enriched: 0, not_enriched: 0, incomplete: 0 };
    for (const r of this.results) c[r.outcome]++;
    return c;
  }
}

/**
 * Ends the observation window, in this order:
 *  1. close the tracker's intake: the deadline. Later arrivals, from either
 *     source, are recorded as after-window arrivals and nothing else;
 *  2. report the deadline (`onWindowEnd`), in the same synchronous step;
 *  3. close the push source. If that throws, the steps below still run and
 *     the error is returned as `pushCloseError`;
 *  4. stop the polling loop, waiting at most `loopStopMs` for its cycle;
 *  5. drain the observations accepted before the deadline.
 * Bounded by `loopStopMs + drainMs + abortGraceMs`.
 */
export async function endWindow(o: {
  tracker: ArrivalTracker;
  closePushSource: () => void;
  loop: LoopHandle;
  loopStopMs: number;
  drainMs: number;
  abortGraceMs: number;
  onWindowEnd: (at: { inFlight: number; queued: number }) => void;
}) {
  o.onWindowEnd(o.tracker.closeIntake());
  let pushCloseError: string | null = null;
  try {
    o.closePushSource();
  } catch (e) {
    pushCloseError = e instanceof Error ? e.message : String(e);
  }
  const loopStop = await o.loop.stop(o.loopStopMs);
  const drain = await o.tracker.drain(o.drainMs, { abortGraceMs: o.abortGraceMs });
  return { loopStop, drain, pushCloseError };
}

/**
 * Classifies one observation from its checks: enriched if any check saw
 * enrichment; "not_enriched" only when every scheduled check returned an
 * answer and none saw it; otherwise incomplete (a check failed, or the run
 * ended before the schedule finished).
 */
export function classify(checks: readonly { ok: boolean; enriched: boolean }[], planned: number, interrupted: boolean): { outcome: Outcome; reason?: string } {
  if (checks.some((c) => c.ok && c.enriched)) return { outcome: "enriched" };
  const answered = checks.filter((c) => c.ok).length;
  if (answered === planned && !interrupted) return { outcome: "not_enriched" };
  const failed = checks.filter((c) => !c.ok).length;
  const reasons = [];
  if (interrupted) reasons.push(`run ended after ${checks.length} of ${planned} checks`);
  if (failed) reasons.push(`${failed} check${failed === 1 ? "" : "s"} failed`);
  return { outcome: "incomplete", reason: reasons.join("; ") || `${answered} of ${planned} checks answered` };
}

// ---------------------------------------------------------------- request budget

/**
 * Expected HTTP requests per minute from the probe in steady state (after
 * the one-off start-up reads). Each figure is per HTTP request as logged in
 * requests.jsonl; viem sends parallel RPC calls as one batched request.
 */
export function expectedRates(p: { blocksPerMin: number; enrichChecksPerBlock: number; finalityIntervalS: number; bsFinalityEvery: number; retries: number }) {
  const finCycles = 60 / p.finalityIntervalS;
  const rpc = {
    finalityLoop: finCycles, // head + finalized, one batch per cycle; also the arrival fallback when the socket is down
    finalityConfirm: finCycles / p.bsFinalityEvery, // at most one re-read of the tag per Blockscout comparison
    headerPerArrival: p.blocksPerMin,
  };
  const blockscout = {
    enrichmentChecks: p.blocksPerMin * p.enrichChecksPerBlock,
    finalityCompare: (finCycles / p.bsFinalityEvery) * 2,
  };
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  const rpcTotal = sum(rpc);
  const bsTotal = sum(blockscout);
  return { rpc, blockscout, rpcPerMin: rpcTotal, blockscoutPerMin: bsTotal, rpcWorstWithRetries: rpcTotal * (1 + p.retries), blockscoutWorstWithRetries: bsTotal * (1 + p.retries) };
}


// ---------------------------------------------------------------- rewards sample

/**
 * Checks the page used for the rewards sample. The probe asks Blockscout for
 * `/blocks?type=block&block_number=<finalized + 1>`, expecting the keyset
 * page that starts just below that number (heights finalized, finalized − 1, …).
 * This does not assume the semantics: it checks what came back.
 *
 * Contract (`ok`): the page is not empty, its first height is exactly the
 * finalized height, and heights are strictly descending. So nothing on it is
 * above finalized. Every number must be a whole, non-negative one; if not,
 * nothing else is checked. A hole further down the page is noted, not failed.
 */
export function checkRewardsPage(p: { finalized: number; requestedBlockNumber: number; pageHeights: readonly number[] }) {
  const whole = (x: number) => Number.isSafeInteger(x) && x >= 0;
  const bad = [["finalized height", p.finalized] as const, ["requested block number", p.requestedBlockNumber] as const, ...p.pageHeights.map((x) => ["page height", x] as const)].filter(([, x]) => !whole(x));
  if (bad.length)
    return { requestedBlockNumber: p.requestedBlockNumber, finalized: p.finalized, top: null, bottom: null, count: p.pageHeights.length, descending: false, contiguous: false, aboveFinalized: 0, ok: false, problems: bad.map(([name, x]) => `${name} is not a whole number: ${String(x)}`), notes: [] as string[] };
  const h = p.pageHeights;
  const top = h.length ? Math.max(...h) : null;
  const bottom = h.length ? Math.min(...h) : null;
  const descending = h.every((x, i) => i === 0 || x < h[i - 1]!);
  const contiguous = descending && h.every((x, i) => i === 0 || x === h[i - 1]! - 1);
  const aboveFinalized = h.filter((x) => x > p.finalized);
  // Failures: the page is not the intended range.
  const problems: string[] = [];
  if (!h.length) problems.push("page is empty");
  if (aboveFinalized.length) problems.push(`${aboveFinalized.length} height(s) above finalized ${p.finalized} (e.g. ${aboveFinalized[0]})`);
  if (!descending) problems.push("heights are not strictly descending");
  if (top != null && top < p.finalized) problems.push(`page starts at ${top}, ${p.finalized - top} below finalized ${p.finalized}`);
  // An indexing hole further down does not change which range the page covers.
  const notes: string[] = [];
  if (descending && !contiguous) notes.push("heights have gaps");
  return { requestedBlockNumber: p.requestedBlockNumber, finalized: p.finalized, top, bottom, count: h.length, descending, contiguous, aboveFinalized: aboveFinalized.length, ok: problems.length === 0, problems, notes };
}
