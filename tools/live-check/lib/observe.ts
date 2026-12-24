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
  /** Stops scheduling and waits for a cycle in progress to finish. */
  stop(): Promise<void>;
  readonly cycles: number;
  /** Start times and end times of each completed cycle (ms). */
  readonly history: readonly { start: number; end: number }[];
}

/**
 * Runs `fn`, waits `intervalMs` after it completes, runs it again… A slow
 * cycle delays the next one instead of overlapping it. Errors thrown by `fn`
 * are passed to `onError` and do not stop the loop.
 */
export function startLoop(fn: () => Promise<void>, intervalMs: number, opts: { clock?: Clock; onError?: (e: unknown) => void; runImmediately?: boolean } = {}): LoopHandle {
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
          await fn();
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
    async stop() {
      ac.abort();
      if (current) await current;
      await loop;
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

export interface TrackerStats {
  offered: number;
  duplicates: number;
  started: number;
  completed: number;
  /** Arrivals refused because the queue was full (recorded with height and time). */
  droppedQueueFull: { height: number; at: number }[];
  /** Arrivals still queued, never started, when the run ended. */
  droppedAtClose: { height: number; at: number }[];
  /** Arrivals after close (the observation deadline). Counted, not observed. */
  afterClose: number;
  maxInFlightSeen: number;
}

export class ArrivalTracker {
  readonly results: Observation[] = [];
  readonly stats: TrackerStats = { offered: 0, duplicates: 0, started: 0, completed: 0, droppedQueueFull: [], droppedAtClose: [], afterClose: 0, maxInFlightSeen: 0 };
  private seen = new Set<number>();
  private queue: { height: number; source: "push" | "poll"; seenAt: number }[] = [];
  private inFlight = new Set<Promise<void>>();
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
      return "closed";
    }
    if (this.seen.has(height)) {
      this.stats.duplicates++;
      return "duplicate";
    }
    this.seen.add(height);
    this.stats.offered++;
    const item = { height, source, seenAt: this.clock.now() };
    if (this.inFlight.size < this.opts.maxConcurrent) {
      this.start(item);
      return "started";
    }
    if (this.queue.length < this.opts.maxQueued) {
      this.queue.push(item);
      return "queued";
    }
    this.stats.droppedQueueFull.push({ height, at: item.seenAt });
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
      this.results.push(obs);
      this.stats.completed++;
    })().finally(() => {
      this.inFlight.delete(p);
      const next = this.queue.shift();
      if (next && !this.closed) this.start(next);
      else if (next) this.queue.unshift(next);
    });
    this.inFlight.add(p);
    this.stats.maxInFlightSeen = Math.max(this.stats.maxInFlightSeen, this.inFlight.size);
  }

  /**
   * End of the observation window: stop accepting arrivals and record queued
   * ones as not started; wait up to `graceMs` for observations in progress to
   * finish their scheduled checks; then signal the rest to stop, so they
   * report themselves as incomplete.
   */
  async drain(graceMs: number): Promise<{ timedOut: boolean; waitedMs: number }> {
    this.closed = true;
    for (const q of this.queue.splice(0)) this.stats.droppedAtClose.push({ height: q.height, at: q.seenAt });
    const t0 = this.clock.now();
    const all = () => Promise.all([...this.inFlight]);
    if (this.inFlight.size === 0) return { timedOut: false, waitedMs: 0 };
    const graceAc = new AbortController();
    const timedOut = await Promise.race([all().then(() => false), this.clock.sleep(graceMs, graceAc.signal).then(() => true)]);
    graceAc.abort();
    if (timedOut) {
      this.abort.abort();
      await all();
    }
    return { timedOut, waitedMs: this.clock.now() - t0 };
  }

  /** Counts by outcome, for the summary. */
  outcomes(): Record<Outcome, number> {
    const c: Record<Outcome, number> = { enriched: 0, not_enriched: 0, incomplete: 0 };
    for (const r of this.results) c[r.outcome]++;
    return c;
  }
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
