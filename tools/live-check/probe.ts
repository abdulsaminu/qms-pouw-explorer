/**
 * Live integration probe for QMS Testnet 2 (read-only).
 *
 *   NODE_USE_ENV_PROXY=1 pnpm exec tsx tools/live-check/probe.ts [--minutes 6] [--out dir]
 *
 * Uses the project's own qms-data clients, so every live response is also
 * checked against the zod schemas (drift is logged, not fatal). Every request
 * is logged with time, method, URL, status, duration and rate-limit headers.
 *
 * Covers checks 1–7 of the live-integration brief:
 *  1 RPC connectivity and chain identity      5 RPC vs Blockscout finality
 *  2 Blockscout REST connectivity             6 request rates and rate-limit headers
 *  3 Blockscout WebSocket subscription        7 reward allocation and N+1 withdrawals
 *  4 new-block arrival and PoUW enrichment
 * Check 8 (outage, recovery, reset) runs in the browser: tools/live-check/app.mjs.
 *
 * No wallets, keys, transactions or writes.
 *
 * Request budget (HTTP requests, steady state, ~6 blocks/min; see expectedRates()
 * and README). The same whether or not the socket is open, because the
 * arrival fallback reuses the finality loop's head reading:
 *   RPC         ≈ 6 finality+head batches + ≤ 2 tag re-reads + 6 headers  ≈ 14/min
 *   Blockscout  ≈ 6 blocks × ≤ 5 checks (fewer once enriched) + 4 finality ≤ 34/min
 * Worst case with one retry per call: twice those (RPC ≤ 28, Blockscout ≤ 68/min).
 * One-off: start-up 4 RPC + 2 Blockscout; rewards sample 1 + ~15 RPC batches + 1 page.
 * Blockscout allows 300 requests per ~60 s window per address.
 *
 * Timeline: start-up reads (checks 1, 2) and the rewards sample (check 7) run
 * first and are not part of the observation window. The window (checks 3–6)
 * starts after them and lasts exactly --minutes. At the deadline the probe
 * first stops taking arrivals (window_end marks that moment), then closes the
 * socket, stops polling, drains the observations already accepted
 * (--drain-seconds, hard-bounded) and writes summary.json. Arrivals after the
 * deadline are only recorded, as after_window_arrival.
 *
 * Log format: FORMAT below, in summary.json and in the first event
 * (run_start). The analyser uses it to tell these logs from older ones.
 */
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import {
  QMS_TESTNET_2,
  connectBlockSocket,
  createBlockscoutClient,
  createRpcClient,
  isEnriched,
  mergeBlock,
  normaliseHeader,
  readRateLimitHeaders,
  reconcileWithdrawals,
  type RawBsBlock,
} from "../../packages/qms-data/src/index.ts";
import { ArrivalTracker, checkRewardsPage, classify, endWindow, expectedRates, parseDrainSeconds, parseMinutes, realClock, startLoop, type Observation, type Observer } from "./lib/observe.ts";

const FORMAT = "qms-live-check/probe@3";

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1]! : d;
};
const argOrUndefined = (k: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? (process.argv[i + 1] ?? "") : undefined;
};
let MINUTES: number;
let DRAIN_MS: number;
try {
  MINUTES = parseMinutes(argOrUndefined("minutes"));
  // Default 105 s: long enough for the last scheduled check (+90 s) plus a margin.
  DRAIN_MS = parseDrainSeconds(argOrUndefined("drain-seconds")) * 1000;
} catch (e) {
  console.error(`probe: ${(e as Error).message}`);
  process.exit(2);
}
const MAX_CONCURRENT = 12; // observations in progress at once (≈ 90 s each at ~6 blocks/min ⇒ ~9 needed)
const MAX_QUEUED = 24; // waiting to start; beyond this an arrival is dropped and recorded
const FINALITY_INTERVAL_MS = 10_000;
const BS_FINALITY_EVERY = 3; // Blockscout finality comparison every 3rd finality cycle (30 s)
/** After the drain limit, how long stopped observers may take to report before they are abandoned. */
const ABORT_GRACE_MS = 5_000;
/** How long shutdown waits for a finality cycle in progress. */
const LOOP_STOP_MS = 20_000;
const OUT = arg("out", join("live-results", new Date().toISOString().replace(/[:.]/g, "-")));
mkdirSync(OUT, { recursive: true });
const REQ = join(OUT, "requests.jsonl");
const EVT = join(OUT, "events.jsonl");
const iso = () => new Date().toISOString();
const event = (kind: string, data: Record<string, unknown>) => {
  const line = { t: iso(), kind, ...data };
  appendFileSync(EVT, JSON.stringify(line, (_, v) => (typeof v === "bigint" ? v.toString() : v)) + "\n");
  console.log(`${line.t} ${kind} ${JSON.stringify(data, (_, v) => (typeof v === "bigint" ? v.toString() : v)).slice(0, 220)}`);
};

let lastRequestUrl: string | null = null;
/** Instrumented fetch: logs every request; never retries on its own. */
const logged = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  let rpcMethod: string | undefined;
  if (typeof init?.body === "string") {
    try {
      const b = JSON.parse(init.body);
      rpcMethod = Array.isArray(b) ? b.map((x) => x.method).join(",") : b.method;
    } catch {
      /* not JSON */
    }
  }
  const t0 = Date.now();
  lastRequestUrl = url;
  try {
    const res = await fetch(input, init);
    const rl = readRateLimitHeaders(res.headers, Date.now());
    appendFileSync(REQ, JSON.stringify({ t: new Date(t0).toISOString(), method, url, rpcMethod, status: res.status, ms: Date.now() - t0, rl }) + "\n");
    return res;
  } catch (e) {
    appendFileSync(REQ, JSON.stringify({ t: new Date(t0).toISOString(), method, url, rpcMethod, error: String(e), ms: Date.now() - t0 }) + "\n");
    throw e;
  }
};

/** --standin: dry run against the local synthetic stand-in (results are labelled SYNTHETIC). */
const STANDIN = process.argv.includes("--standin");
const cfg = STANDIN
  ? { ...QMS_TESTNET_2, rpcUrl: "http://127.0.0.1:8599/rpc", blockscoutApiUrl: "http://127.0.0.1:8599/api/v2", blockscoutSocketUrl: "" }
  : QMS_TESTNET_2;
const drift = (d: unknown) => event("schema_drift", { d });
const rpc = createRpcClient(cfg, { fetch: logged, onDrift: drift, retries: 1 });
const bs = createBlockscoutClient(cfg, { fetch: logged, retries: 1 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const safe = async <T>(label: string, f: () => Promise<T>): Promise<T | null> => {
  try {
    return await f();
  } catch (e) {
    event("error", { label, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) });
    return null;
  }
};

/** Resolves with null when the signal aborts first (the request itself may keep running until its own timeout). */
const orAbort = <T>(p: Promise<T>, signal: AbortSignal): Promise<T | null> =>
  signal.aborted
    ? Promise.resolve(null)
    : new Promise<T | null>((resolve, reject) => {
        const onAbort = () => resolve(null);
        signal.addEventListener("abort", onAbort, { once: true });
        p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
      });

const summary: Record<string, unknown> = { format: FORMAT, data: STANDIN ? "SYNTHETIC (local stand-in)" : "LIVE (QMS Testnet 2)", startedAt: iso(), minutes: MINUTES, endpoints: { rpc: cfg.rpcUrl, blockscout: cfg.blockscoutApiUrl, socket: cfg.blockscoutSocketUrl } };

event("run_start", { format: FORMAT, data: summary.data, minutes: MINUTES, drainMs: DRAIN_MS });

// ---------------------------------------------------------------- 1. RPC identity
const chainId = await safe("eth_chainId", () => rpc.chainId());
const genesis = await safe("genesis", () => rpc.genesisHash());
const head0 = await safe("eth_blockNumber", () => rpc.blockNumber());
const fin0 = await safe("finalized", () => rpc.finalizedHeight());
summary.c1 = { chainId, expectedChainId: cfg.chainId, genesis, expectedGenesis: cfg.genesisHash, chainOk: chainId === cfg.chainId, genesisOk: genesis === cfg.genesisHash.toLowerCase(), head: head0, finalized: fin0 };
event("c1_rpc_identity", summary.c1 as Record<string, unknown>);

// ---------------------------------------------------------------- 2. Blockscout REST
const stats = await safe("stats", () => bs.stats());
const page1 = await safe("blocks page 1", () => bs.blocks());
summary.c2 = {
  stats: stats ? { average_block_time: stats.average_block_time, total_blocks: (stats as Record<string, unknown>).total_blocks } : null,
  page1: page1 ? { count: page1.items.length, top: page1.items[0]?.height, bottom: page1.items.at(-1)?.height, next: page1.next, pending: page1.items.filter((b) => !isEnriched(b)).length } : null,
};
event("c2_blockscout_rest", summary.c2 as Record<string, unknown>);

// ---------------------------------------------------------------- 3 + 4. socket, arrivals, enrichment
// Every new block seen during the run is observed (bounded concurrency, no permanent cap).
// Arrivals come from the socket; while it is not open, from the head read by the finality loop.
const ENRICH_OFFSETS = [5_000, 15_000, 30_000, 60_000, 90_000];
const socketLog: { t: string; status: string }[] = [];
const socketOpen = () => socketLog.at(-1)?.status === "open";

// Every request an observer makes stops when the drain's limit passes: Blockscout reads take the
// signal (and abort their fetch); the RPC header read is abandoned (viem's own 15 s timeout ends it).
const observer: Observer = async ({ height, source, seenAt, signal }) => {
  const header = await safe(`rpc header ${height}`, () => orAbort(rpc.header(height), signal));
  const checks: { at: number; ok: boolean; enriched: boolean; hash?: string }[] = [];
  for (const off of ENRICH_OFFSETS) {
    await realClock.sleep(seenAt + off - Date.now(), signal);
    if (signal.aborted) break;
    let b: RawBsBlock | null = null;
    try {
      b = await bs.block(height, signal);
    } catch (e) {
      if (signal.aborted) break; // stopped by the drain: not a failed check
      event("error", { label: `bs block ${height}`, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) });
    }
    checks.push({ at: Date.now(), ok: !!b, enriched: !!b && isEnriched(b), ...(b ? { hash: b.hash.toLowerCase() } : {}) });
    if (b && isEnriched(b)) break;
  }
  const interrupted = signal.aborted && !checks.some((c) => c.enriched);
  const { outcome, reason } = classify(checks, ENRICH_OFFSETS.length, interrupted);
  const ts = header?.timestamp ?? null;
  const enrichedAt = checks.find((c) => c.enriched)?.at ?? null;
  const lastPending = checks.filter((c) => c.ok && !c.enriched).at(-1)?.at ?? null;
  const obs: Observation = {
    height,
    source,
    seenAt,
    outcome,
    checksDone: checks.filter((c) => c.ok).length,
    checksPlanned: ENRICH_OFFSETS.length,
    ...(reason ? { reason } : {}),
    data: {
      blockTs: ts,
      // Seconds after the block timestamp; null when not measured.
      seenLagS: ts != null ? +(seenAt / 1000 - ts).toFixed(1) : null,
      enrichedWithinS: enrichedAt != null && ts != null ? +(enrichedAt / 1000 - ts).toFixed(1) : null,
      lastPendingS: lastPending != null && ts != null ? +(lastPending / 1000 - ts).toFixed(1) : null,
      hashAgree: header && checks.some((c) => c.hash) ? checks.filter((c) => c.hash).every((c) => c.hash === header.hash) : null,
    },
  };
  event("c4_block", { ...obs, data: undefined, ...obs.data });
  return obs;
};
const tracker = new ArrivalTracker(observer, { maxConcurrent: MAX_CONCURRENT, maxQueued: MAX_QUEUED });
const offer = (height: number, source: "push" | "poll") => {
  const r = tracker.offer(height, source);
  if (r === "dropped") event("c4_dropped", { height, source, reason: "queue full", inFlight: tracker.inFlightCount, queued: tracker.queuedCount });
  if (r === "closed") event("after_window_arrival", { height, source });
};

// ---------------------------------------------------------------- 7. rewards and N+1 withdrawals
// Blockscout pages blocks by keyset: ?block_number=N returns the page of heights below N, newest
// first. N = finalized + 1 therefore asks for finalized, finalized − 1, … The page actually
// returned is checked (checkRewardsPage) and only heights at or below finalized are sampled.
async function rewards() {
  const fin = await safe("finalized", () => rpc.finalizedHeight());
  if (fin == null) return null;
  const requested = fin + 1;
  const page = await safe("blocks for rewards", () => bs.blocks({ cursor: requested }));
  const requestUrl = lastRequestUrl;
  if (!page) return null;
  const heights = page.items.map((b: RawBsBlock) => b.height);
  summary.c7Sample = { requestUrl, ...checkRewardsPage({ finalized: fin, requestedBlockNumber: requested, pageHeights: heights }), pageHeights: heights };
  event("c7_sample", summary.c7Sample as Record<string, unknown>);
  const rows = [];
  for (const raw of page.items.filter((b: RawBsBlock) => b.height <= fin && isEnriched(b)).slice(0, 15)) {
    const [hN, hN1] = await Promise.all([safe(`rpc ${raw.height}`, () => rpc.rawBlock(raw.height)), safe(`rpc ${raw.height + 1}`, () => rpc.header(raw.height + 1))]);
    if (!hN || !hN1) continue;
    const b = mergeBlock({ header: normaliseHeader(hN), explorer: raw, qubo: null, finalizedHeight: fin });
    const rec = reconcileWithdrawals(b, hN1.withdrawals);
    const r = b.rewards!;
    rows.push({
      height: raw.height,
      newBlock: r.newBlockReward,
      proof: r.proofReward,
      finalization: r.finalizationReward,
      burnt: r.burntReward,
      gross: r.grossAllocation,
      proofIncluded: r.proofIncluded,
      shares: r.grossAllocation > 0n ? { miner: Number((r.newBlockReward * 1000n) / r.grossAllocation) / 10, proof: Number((r.proofReward * 1000n) / r.grossAllocation) / 10, burnt: Number((r.burntReward * 1000n) / r.grossAllocation) / 10 } : null,
      withdrawalsNext: hN1.withdrawals.map((w) => ({ to: w.address, amount: w.amount })),
      reconciliation: rec.result,
      expected: rec.expected,
      actual: rec.actual,
      checks: b.checks.map((c) => `${c.id}:${c.kind}:${c.result}`),
    });
    await sleep(500);
  }
  return rows;
}

// ---------------------------------------------------------------- run
const rewardsRows = await rewards();
summary.c7 = rewardsRows;
event("c7_rewards", { blocks: rewardsRows?.length ?? 0, matches: rewardsRows?.filter((r) => r.reconciliation === "match").length ?? 0 });

// ---------------------------------------------------------------- observation window (checks 3–6)
// Starts here, after the start-up reads and the rewards sample, and lasts exactly MINUTES.
const WINDOW_MS = MINUTES * 60_000;
const WINDOW_START = Date.now();
event("window_start", { minutes: MINUTES });
let pushFrames = 0;
const sock = !cfg.blockscoutSocketUrl
  ? (event("c3_socket_status", { status: "disabled (no socket URL)" }), { close() {} })
  : connectBlockSocket(cfg, {
      onNewBlock: (b) => {
        // A frame can still arrive while the socket closes: after the window, it is not part of check 3 or 4.
        if (tracker.isClosed) return offer(b.height, "push");
        pushFrames++;
        event("c3_push", { height: b.height, hash: b.hash });
        offer(b.height, "push");
      },
      onStatus: (s) => {
        socketLog.push({ t: iso(), status: s });
        event("c3_socket_status", { status: s });
      },
    });

// ---------------------------------------------------------------- 5. finality (and the arrival fallback)
const finality: {
  t: string;
  head: number | null;
  rpcFinalized: number | null;
  bsFinalityAtRpcFinalized?: string | null;
  bsFinalityAbove?: string | null;
  /** RPC finalized read again after the Blockscout reads. "Blockscout ahead" counts only if this still says so. */
  rpcFinalizedAfter?: number | null;
  bsAheadConfirmed?: boolean | null;
}[] = [];
let finTick = 0;
/** Highest head seen; set by the first cycle at the window start (blocks before it are not observed). */
let lastHead: number | null = null;
// Self-scheduling: a slow cycle delays the next instead of overlapping it.
// Head and finalized are read in one batched HTTP request.
const finLoop = startLoop(
  async (stop) => {
    finTick++;
    const pair = await safe("finalized+head", () => orAbort(rpc.finalizedAndHead(), stop));
    const h = pair?.head ?? null;
    const f = pair?.finalized ?? null;
    const row: (typeof finality)[number] = { t: iso(), head: h, rpcFinalized: f };
    // Arrival fallback: while the socket is not open, new heights come from this reading.
    if (h != null && lastHead == null) lastHead = h;
    else if (h != null && lastHead != null && h > lastHead) {
      if (!socketOpen()) for (let x = lastHead + 1; x <= h; x++) offer(x, "poll");
      lastHead = h;
    }
    if (f != null && finTick % BS_FINALITY_EVERY === 0) {
      // Every 30 s: what does Blockscout say at the RPC finalized height and just above it?
      const [at, above] = await Promise.all([safe("bs fin", () => bs.block(f, stop)), safe("bs fin+1", () => bs.block(f + 1, stop))]);
      row.bsFinalityAtRpcFinalized = at?.finality ?? null;
      row.bsFinalityAbove = above?.finality ?? null;
      // The reads are seconds apart; finality may have advanced in between. Re-read the RPC tag
      // after Blockscout, as the app does, before calling Blockscout "ahead".
      if (row.bsFinalityAbove === "finalized") {
        row.rpcFinalizedAfter = await safe("finalized after", () => orAbort(rpc.finalizedHeight(), stop));
        row.bsAheadConfirmed = row.rpcFinalizedAfter == null ? null : row.rpcFinalizedAfter < f + 1;
      }
    }
    finality.push(row);
    event("c5_finality", row as unknown as Record<string, unknown>);
  },
  FINALITY_INTERVAL_MS,
  // The first cycle runs at the window start and sets the head baseline.
  { runImmediately: true, onError: (e) => event("error", { label: "finality loop", error: String(e) }) },
);


await realClock.sleep(WINDOW_START + WINDOW_MS - Date.now());
let WINDOW_END = 0;
// Intake closes first, so nothing that arrives from here on enters the measurement. Then the sources
// stop, and observations already accepted finish their scheduled checks (up to DRAIN_MS) or are stopped.
// Hard-bounded: LOOP_STOP_MS for polling, then DRAIN_MS + ABORT_GRACE_MS.
const { loopStop, drain, pushCloseError } = await endWindow({
  tracker,
  closePushSource: () => sock.close(),
  loop: finLoop,
  loopStopMs: LOOP_STOP_MS,
  drainMs: DRAIN_MS,
  abortGraceMs: ABORT_GRACE_MS,
  onWindowEnd: (at) => {
    WINDOW_END = Date.now();
    event("window_end", { minutes: MINUTES, measuredMs: WINDOW_END - WINDOW_START, ...at });
  },
});
if (pushCloseError) event("error", { label: "push source", error: `close failed: ${pushCloseError}` });
if (loopStop.timedOut) event("error", { label: "finality loop", error: `cycle still running ${LOOP_STOP_MS / 1000} s after stop; abandoned` });
event("drain", { ...drain, graceMs: DRAIN_MS, abortGraceMs: ABORT_GRACE_MS });

const outcomes = tracker.outcomes();
const st = tracker.stats;
const bySource = (src: "push" | "poll") => ({
  offered: st.offeredBySource[src],
  completed: tracker.results.filter((r) => r.source === src && !/abandoned/.test(r.reason ?? "")).length,
  abandoned: tracker.results.filter((r) => r.source === src && /abandoned/.test(r.reason ?? "")).length,
  droppedQueueFull: st.droppedQueueFull.filter((d) => d.source === src).length,
  droppedAtClose: st.droppedAtClose.filter((d) => d.source === src).length,
  duplicates: st.duplicatesBySource[src],
});
summary.window = { requestedMs: WINDOW_MS, startedAt: new Date(WINDOW_START).toISOString(), endedAt: new Date(WINDOW_END).toISOString(), measuredMs: WINDOW_END - WINDOW_START };
summary.c3 = {
  socket: socketLog,
  /** WebSocket new_block frames received during the window (including repeats of a height). */
  frames: pushFrames,
  push: bySource("push"),
  poll: bySource("poll"),
};
summary.c4 = {
  outcomes,
  stats: tracker.stats,
  drain,
  enrichOffsetsMs: ENRICH_OFFSETS,
  observations: [...tracker.results].sort((a, b) => a.height - b.height),
};
summary.c5 = finality;
summary.budget = {
  note: "Expected steady-state HTTP requests per minute, from expectedRates(); compare with the measured rates in summary.md.",
  ...expectedRates({ blocksPerMin: 6, enrichChecksPerBlock: ENRICH_OFFSETS.length, finalityIntervalS: FINALITY_INTERVAL_MS / 1000, bsFinalityEvery: BS_FINALITY_EVERY, retries: 1 }),
};
summary.endedAt = iso();
writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
event("probe_end", { format: FORMAT, outcomes, droppedQueueFull: st.droppedQueueFull.length, droppedAtClose: st.droppedAtClose.length, abandoned: st.abandoned, afterWindow: st.afterClose });
console.log(`\nwrote ${OUT}`);
process.exit(0);
