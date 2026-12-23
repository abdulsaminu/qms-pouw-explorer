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
 * No wallets, keys, transactions or writes. Budget: Blockscout ≤ ~30 req/min,
 * RPC ≤ ~20 req/min, well under the 300 / 60 s Blockscout window.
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

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1]! : d;
};
const MINUTES = Number(arg("minutes", "6"));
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

const summary: Record<string, unknown> = { data: STANDIN ? "SYNTHETIC (local stand-in)" : "LIVE (QMS Testnet 2)", startedAt: iso(), minutes: MINUTES, endpoints: { rpc: cfg.rpcUrl, blockscout: cfg.blockscoutApiUrl, socket: cfg.blockscoutSocketUrl } };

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
interface Arrival {
  height: number;
  pushAt: number;
  blockTs?: number;
  rpcHash?: string;
  checks: { at: number; enriched: boolean }[];
  enrichedAt?: number;
  hashAgree?: boolean;
}
const arrivals = new Map<number, Arrival>();
const socketLog: { t: string; status: string }[] = [];
const ENRICH_OFFSETS = [5_000, 15_000, 30_000, 60_000, 90_000];
const MAX_TRACKED = 12;

function track(height: number) {
  if (arrivals.has(height) || arrivals.size >= MAX_TRACKED) return;
  const a: Arrival = { height, pushAt: Date.now(), checks: [] };
  arrivals.set(height, a);
  void (async () => {
    const h = await safe(`rpc header ${height}`, () => rpc.header(height));
    if (h) {
      a.blockTs = h.timestamp;
      a.rpcHash = h.hash;
    }
    for (const off of ENRICH_OFFSETS) {
      await sleep(Math.max(0, a.pushAt + off - Date.now()));
      const b = await safe(`bs block ${height}`, () => bs.block(height));
      if (!b) continue;
      const enriched = isEnriched(b);
      a.checks.push({ at: Date.now(), enriched });
      a.hashAgree = a.rpcHash ? b.hash.toLowerCase() === a.rpcHash : undefined;
      if (enriched) {
        a.enrichedAt = Date.now();
        break;
      }
    }
    event("c4_block", {
      height,
      pushLagS: a.blockTs ? (a.pushAt / 1000 - a.blockTs).toFixed(1) : null,
      enrichedWithinS: a.enrichedAt && a.blockTs ? (a.enrichedAt / 1000 - a.blockTs).toFixed(1) : null,
      lastPendingS: (() => {
        const p = a.checks.filter((c) => !c.enriched).at(-1);
        return p && a.blockTs ? (p.at / 1000 - a.blockTs).toFixed(1) : null;
      })(),
      checks: a.checks.length,
      hashAgree: a.hashAgree,
    });
  })();
}

const sock = !cfg.blockscoutSocketUrl
  ? (event("c3_socket_status", { status: "disabled (no socket URL)" }), { close() {} })
  : connectBlockSocket(cfg, {
  onNewBlock: (b) => {
    event("c3_push", { height: b.height, hash: b.hash });
    track(b.height);
  },
  onStatus: (s) => {
    socketLog.push({ t: iso(), status: s });
    event("c3_socket_status", { status: s });
  },
});

// Fallback: if the socket never opens, track arrivals by polling the head (5 s).
let lastHead = head0 ?? 0;
const headPoll = setInterval(async () => {
  // Fall back whenever the socket is not open now (it may open and later close).
  if (socketLog.at(-1)?.status === "open") return;
  const h = await safe("eth_blockNumber poll", () => rpc.blockNumber());
  if (h && h > lastHead) {
    for (let x = lastHead + 1; x <= h; x++) track(x);
    lastHead = h;
  }
}, 5_000);

// ---------------------------------------------------------------- 5. finality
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
const finPoll = setInterval(async () => {
  finTick++;
  const [h, f] = await Promise.all([safe("head", () => rpc.blockNumber()), safe("finalized", () => rpc.finalizedHeight())]);
  const row: (typeof finality)[number] = { t: iso(), head: h, rpcFinalized: f };
  if (f != null && finTick % 3 === 0) {
    // Every 30 s: what does Blockscout say at the RPC finalized height and just above it?
    const [at, above] = await Promise.all([safe("bs fin", () => bs.block(f)), safe("bs fin+1", () => bs.block(f + 1))]);
    row.bsFinalityAtRpcFinalized = at?.finality ?? null;
    row.bsFinalityAbove = above?.finality ?? null;
    // The reads are seconds apart; finality may have advanced in between. Re-read the RPC tag
    // after Blockscout, as the app does, before calling Blockscout "ahead".
    if (row.bsFinalityAbove === "finalized") {
      row.rpcFinalizedAfter = await safe("finalized after", () => rpc.finalizedHeight());
      row.bsAheadConfirmed = row.rpcFinalizedAfter == null ? null : row.rpcFinalizedAfter < f + 1;
    }
  }
  finality.push(row);
  event("c5_finality", row as unknown as Record<string, unknown>);
}, 10_000);

// ---------------------------------------------------------------- 7. rewards and N+1 withdrawals
async function rewards() {
  const fin = await safe("finalized", () => rpc.finalizedHeight());
  const page = await safe("blocks for rewards", () => bs.blocks({ cursor: (fin ?? 0) + 1 }));
  if (!page || fin == null) return null;
  const rows = [];
  for (const raw of page.items.filter((b: RawBsBlock) => isEnriched(b)).slice(0, 15)) {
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

await sleep(MINUTES * 60_000);
clearInterval(headPoll);
clearInterval(finPoll);
sock.close();
await sleep(1000);

summary.c3 = { socket: socketLog, pushes: arrivals.size };
summary.c4 = [...arrivals.values()];
summary.c5 = finality;
summary.endedAt = iso();
writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
console.log(`\nwrote ${OUT}`);
process.exit(0);
