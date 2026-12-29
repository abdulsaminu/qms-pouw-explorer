#!/usr/bin/env node
/**
 * Local QMS Testnet 2 stand-in for development, end-to-end tests and
 * screenshots. NOT real chain data: a deterministic synthetic chain whose
 * shapes, pacing and patterns follow the Phase 1 samples.
 *
 *   node tools/qms-standin/server.mjs [--port 8599] [--head 180420]
 *
 * Serves, on one port:
 *   POST /rpc                      JSON-RPC (single and batch)
 *   GET  /api/v2/blocks[?type=block&block_number=N]   (cursor: heights < N)
 *   GET  /api/v2/blocks/{n|hash}   GET /api/v2/blocks/{n}/withdrawals   GET /api/v2/stats
 *   GET|HEAD /v1/blocks/{h}/qubo[/instance]
 *   GET  /__control?blockscout=down|up&qubo=down|up&rpc=down|up&mismatch=H&clear=1&reset=1|0&freeze=1|0&unindexed=H&ahead=H
 *        (reset=1 serves a different genesis hash, as after a testnet restart;
 *         unindexed=H: Blockscout answers 404 for block H; ahead=H: Blockscout calls H finalized before the RPC does;
 *         clear=1 removes mismatch, unindexed and ahead;
 *         finstuck=1: the RPC "finalized" tag errors while the head keeps moving;
 *         safe=ok|ahead|down: the RPC "safe" tag equals finalized, is one block ahead of it, or errors;
 *         gaps=1: Blockscout lists the newest blocks out of order, skipping some heights for ~8 s;
 *         blockscout=hang: Blockscout REST accepts requests and never answers;
 *         wrongobj=H: the reported objective of block H is off by one;
 *         instance=ok|corrupt|truncate|stall|slow|down: how matrix downloads behave;
 *         clear=1 also removes wrongobj)
 *
 * QUBO data: blocks 1, 179940 and 179949 carry the real metadata and matrix.
 * Every other block uses the real matrix of 179940 with that block's own
 * identifiers in the file header, a synthetic solution, and an objective
 * computed here, independently of packages/qubo-engine.
 *
 * Patterns modelled on Testnet 2 (21 Dec 2026 samples): ~10 s blocks
 * (1–41 s), PoUW enrichment 5–50 s after a block appears, finalized ≈ head − 2,
 * difficulty 7,348–7,404, rewards 70/5/25 with zero-proof carry-over and
 * withdrawals in N+1 equal to miner + proof shares of N.
 */
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith("--") ? [a.slice(2), all[i + 1]] : null)).filter(Boolean));
const PORT = Number(args.port ?? process.env.STANDIN_PORT ?? 8599);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const GENESIS = "0xd6cc3645464c52b28689279443579352b41211474f0ed14b1fb9115b341cc8dc";
/** The three real QMS instances, served byte for byte at their own heights. */
const REAL_INSTANCE = Object.fromEntries([1, 179940, 179949].map((h) => [h, readFileSync(join(ROOT, `fixtures/qubo/${h}/instance.mtx.gz`))]));
const REAL_META = Object.fromEntries(
  [1, 179940, 179949].map((h) => [h, JSON.parse(readFileSync(join(ROOT, `fixtures/qubo/${h}/meta.json`), "utf8"))]),
);

// ---------------------------------------------------------------- chain model
const H0 = Number(args.head ?? 180420); // head at start
const T0 = Math.floor(Date.now() / 1000); // timestamp of H0
const ctl = { blockscout: "up", qubo: "up", rpc: "up", mismatch: new Set(), unindexed: new Set(), ahead: new Set(), wrongobj: new Set(), instance: "ok", frozen: false, frozenAt: 0, reset: false, finstuck: false, gaps: false, safe: "ok" };

const h256 = (s) => "0x" + createHash("sha256").update(s).digest("hex");
const rnd = (h, salt) => parseInt(createHash("sha256").update(`${salt}:${h}`).digest("hex").slice(0, 8), 16) / 0xffffffff;

/** Seconds between block h−1 and h: mostly 4–14 s, occasional long gaps (1–41 s observed). */
const interval = (h) => {
  const r = rnd(h, "dt");
  return r < 0.05 ? 25 + Math.floor(rnd(h, "dt2") * 16) : 1 + Math.floor(r * 16);
};
const tsCache = new Map([[H0, T0]]);
/** Exact intervals within 20,000 blocks of the start head; a flat 10 s average beyond that. */
function timestamp(h) {
  if (tsCache.has(h)) return tsCache.get(h);
  if (h < H0 - 20_000) return timestamp(H0 - 20_000) - (H0 - 20_000 - h) * 10;
  if (h > H0) {
    let k = h;
    while (!tsCache.has(k - 1)) k--;
    for (; k <= h; k++) tsCache.set(k, tsCache.get(k - 1) + interval(k));
  } else {
    let k = h;
    while (!tsCache.has(k + 1)) k++;
    for (; k >= h; k--) tsCache.set(k, tsCache.get(k + 1) - interval(k + 1));
  }
  return tsCache.get(h);
}
const nowS = () => (ctl.frozen ? ctl.frozenAt : Date.now() / 1000);
function head() {
  let h = H0;
  while (timestamp(h + 1) <= nowS()) h++;
  return h;
}
const finalized = () => head() - 2 - (rnd(head(), "lag") < 0.15 ? 1 : 0);
/** Seconds after its timestamp at which PoUW fields appear (5–50 s). */
const enrichDelay = (h) => 5 + Math.floor(rnd(h, "enr") * 45);
const enriched = (h) => nowS() >= timestamp(h) + enrichDelay(h) || h < H0 - 30;

const blockHash = (h) => (REAL_META[h] ? REAL_META[h].execution_block_hash.toLowerCase() : h === 0 ? (ctl.reset ? h256("other-genesis") : GENESIS) : h256(`block:${h}`));
const parentRoot = (h) => (REAL_META[h] ? REAL_META[h].parent_block_root.toLowerCase() : h256(`pbr:${h}`));
const difficulty = (h) => 7348 + Math.round(28 + 26 * Math.sin(h / 37) + 6 * (rnd(h, "d") - 0.5));
const nonce = (h) => Math.floor(-Math.log(1 - rnd(h, "n") * 0.999) * 1750);
const txCount = (h) => (rnd(h, "tx") < 0.1 ? 0 : Math.floor(rnd(h, "tx2") * 124));
const gasUsed = (h) => txCount(h) * 21000 + Math.floor(txCount(h) * rnd(h, "gas") * 60000);
const miners = ["0x0000000000000000000000000000000000000101", "0x0000000000000000000000000000000000000102", "0x0000000000000000000000000000000000000103"];
const miner = (h) => miners[Math.floor(rnd(h, "m") * 3)];
const BASE_FEE = 7n;
const GWEI = 10n ** 9n;

/** Reward shares in attoQMS, gwei precision; zero-proof blocks carry their proof (and burnt) share to the next. */
const zeroProof = (h) => rnd(h, "zp") < 0.21;
function rewards(h) {
  const minerR = (34_637_296_000n - BigInt(h - 180343) * 2n) * GWEI;
  const unit = 2_474_092_000n * GWEI;
  if (zeroProof(h)) return { miner: minerR, proof: 0n, burnt: 0n };
  let k = 1n;
  for (let p = h - 1; p > 0 && zeroProof(p); p--) k++;
  return { miner: minerR, proof: unit * k, burnt: unit * 5n * k };
}
const priorityFee = (h) => BigInt(txCount(h)) * 41_000_000_000n;

const hex = (n) => "0x" + BigInt(n).toString(16);
function rpcBlock(h, full) {
  if (h < 0 || h > head()) return null;
  const txs = Array.from({ length: txCount(h) }, (_, i) => h256(`tx:${h}:${i}`));
  const prev = h > 0 ? rewards(h - 1) : null;
  return {
    hash: blockHash(h),
    parentHash: h > 0 ? blockHash(h - 1) : "0x" + "0".repeat(64),
    number: hex(h),
    timestamp: hex(timestamp(h)),
    miner: miner(h),
    gasUsed: hex(gasUsed(h)),
    gasLimit: hex(30_000_000),
    baseFeePerGas: hex(BASE_FEE),
    difficulty: "0x0",
    nonce: "0x0000000000000000",
    mixHash: "0x" + "0".repeat(64),
    parentBeaconBlockRoot: parentRoot(h),
    withdrawalsRoot: h256(`wr:${h}`),
    size: hex(1200 + txs.length * 110),
    uncles: [],
    transactions: full
      ? txs.map((t, i) => ({
          hash: t,
          from: "0x" + createHash("sha256").update(`from:${h}:${i}`).digest("hex").slice(0, 40),
          to: "0x" + createHash("sha256").update(`to:${h}:${i}`).digest("hex").slice(0, 40),
          value: hex(BigInt(Math.floor(rnd(`${h}:${i}`, "v") * 1e6)) * 10n ** 12n),
          gas: hex(90000),
          type: "0x2",
          blockNumber: hex(h),
          transactionIndex: hex(i),
          blockHash: blockHash(h),
          nonce: hex(i),
          input: "0x",
          chainId: "0x4c18",
        }))
      : txs,
    withdrawals:
      prev && h > 1
        ? [
            { index: hex(h * 2), validatorIndex: "0x0", address: miner(h - 1), amount: hex(prev.miner / GWEI) },
            ...(prev.proof > 0n ? [{ index: hex(h * 2 + 1), validatorIndex: "0x1", address: miner(h - 1), amount: hex(prev.proof / GWEI) }] : []),
          ]
        : [],
  };
}

function bsBlock(h) {
  const e = enriched(h);
  const r = rewards(h);
  const fin = h <= finalized() || ctl.ahead.has(h) ? "finalized" : "unfinalized";
  const hash = ctl.mismatch.has(h) ? h256(`mismatch:${h}`) : blockHash(h);
  const pf = priorityFee(h);
  return {
    height: h,
    hash,
    parent_hash: blockHash(h - 1),
    timestamp: new Date(timestamp(h) * 1000).toISOString().replace("Z", "000Z"),
    miner: { hash: miner(h), is_contract: false, name: null },
    difficulty: e ? String(difficulty(h)) : "0",
    nonce: e ? "0x" + nonce(h).toString(16).padStart(16, "0") : "0x0000000000000000",
    finality: fin,
    reward_breakdown: e ? { miner: String(r.miner), finalization_proof: String(r.proof), finalization: "0", burnt: String(r.burnt) } : null,
    rewards: e ? [{ reward: String(r.miner + r.proof + pf), type: "Miner Reward" }] : [],
    burnt_fees: String(BigInt(gasUsed(h)) * BASE_FEE),
    priority_fee: String(pf),
    transaction_fees: String(BigInt(gasUsed(h)) * BASE_FEE + pf),
    base_fee_per_gas: "7",
    gas_used: String(gasUsed(h)),
    gas_limit: "30000000",
    transactions_count: txCount(h),
    withdrawals_count: h > 1 ? (rewards(h - 1).proof > 0n ? 2 : 1) : 0,
    size: 1200 + txCount(h) * 110,
    is_pending_update: !e,
    type: "block",
    gas_used_percentage: (gasUsed(h) / 30_000_000) * 100,
    burnt_fees_percentage: 100,
    total_difficulty: null,
    uncles_hashes: [],
  };
}

/** gaps=1: even heights are indexed late, until 8 s after the next block appears (out-of-order indexing). */
const late = (h) => ctl.gaps && h % 2 === 0 && nowS() < timestamp(h + 1) + 8;

/** The 179940 matrix as text after its header, and as integers (lower triangle, column by column). */
const BASE = (() => {
  const text = gunzipSync(REAL_INSTANCE[179940]).toString("latin1");
  const at = text.search(/^1024 1024$/m);
  const body = text.slice(at);
  return { body, tri: Float64Array.from(body.slice(body.indexOf("\n") + 1).trim().split(/\s+/), Number) };
})();

function objective(bits) {
  const ones = [...bits].flatMap((b, i) => (b === "1" ? [i] : []));
  let sum = 0n;
  for (const j of ones)
    for (const i of ones) {
      if (i < j) continue;
      const q = BigInt(BASE.tri[(j * (2 * 1024 - j + 1)) / 2 + (i - j)]);
      sum += i === j ? q : 2n * q;
    }
  return sum;
}

const metaCache = new Map();
function quboMeta(h) {
  if (!metaCache.has(h)) {
    const solution = Array.from({ length: 1024 }, (_, i) => (rnd(`${h}:${i}`, "x") < 0.615 ? "1" : "0")).join("");
    metaCache.set(
      h,
      REAL_META[h] ?? {
        block_number: h,
        execution_block_hash: blockHash(h),
        beacon_slot: h,
        beacon_block_root: h256(`bbr:${h}`),
        parent_block_root: parentRoot(h),
        instance_hash: h256(`ih:${h}`),
        objective_value: objective(solution).toString(),
        problem_size: 1024,
        solution_length: 1024,
        solution,
      },
    );
  }
  const m = metaCache.get(h);
  return ctl.wrongobj.has(h) ? { ...m, objective_value: (BigInt(m.objective_value) + 1n).toString() } : m;
}

let lastInstance = { h: -1, bytes: null };
function instanceBytes(h) {
  if (REAL_INSTANCE[h]) return REAL_INSTANCE[h];
  if (lastInstance.h !== h) {
    const head = `%%MatrixMarket matrix array integer symmetric\n% execution block ${h} (${blockHash(h)}), beacon parent root ${parentRoot(h)}, instance hash ${h256(`ih:${h}`)}\n`;
    lastInstance = { h, bytes: gzipSync(Buffer.from(head + BASE.body, "latin1"), { level: 1 }) };
  }
  return lastInstance.bytes;
}

function sendInstance(req, res, h) {
  if (ctl.instance === "down") return json(res, 503, { error: "unavailable" });
  let bytes = instanceBytes(h);
  if (ctl.instance === "corrupt") {
    bytes = Buffer.from(bytes);
    bytes.fill(0x55, bytes.length >> 1, (bytes.length >> 1) + 4096);
  }
  res.writeHead(200, { "content-type": "application/gzip", "content-length": String(bytes.length), "content-disposition": `attachment; filename="qubo-instance-block-${h}.mtx.gz"` });
  if (req.method === "HEAD") return res.end();
  const half = bytes.length >> 1;
  if (ctl.instance === "truncate") return res.write(bytes.subarray(0, half), () => setTimeout(() => res.destroy(), 200));
  if (ctl.instance === "stall") return res.write(bytes.subarray(0, half));
  if (ctl.instance === "slow") {
    const step = Math.ceil(bytes.length / 40);
    let at = 0;
    const t = setInterval(() => {
      if (res.destroyed) return clearInterval(t);
      res.write(bytes.subarray(at, (at += step)));
      if (at >= bytes.length) {
        clearInterval(t);
        res.end();
      }
    }, 150);
    return;
  }
  return res.end(bytes);
}

// ---------------------------------------------------------------- HTTP
const json = (res, status, body, extra = {}) => {
  const s = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-expose-headers": "x-ratelimit-limit,x-ratelimit-remaining,x-ratelimit-reset", "x-ratelimit-limit": "300", "x-ratelimit-remaining": "290", "x-ratelimit-reset": "30000", ...extra });
  res.end(s);
};

function rpc(req) {
  const { id, method, params = [] } = req;
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  const tag = (t) => (t === "latest" || t === "pending" ? head() : t === "safe" && ctl.safe === "ahead" ? Math.min(head(), finalized() + 1) : t === "finalized" || t === "safe" ? finalized() : t === "earliest" ? 0 : Number(BigInt(t)));
  switch (method) {
    case "eth_chainId":
      return ok("0x4c18");
    case "eth_blockNumber":
      return ok(hex(head()));
    case "eth_getBlockByNumber":
      if (ctl.finstuck && (params[0] === "finalized" || params[0] === "safe")) return { jsonrpc: "2.0", id, error: { code: -32000, message: "stand-in: finalized tag unavailable" } };
      if (ctl.safe === "down" && params[0] === "safe") return { jsonrpc: "2.0", id, error: { code: -32000, message: "stand-in: safe tag unavailable" } };
      return ok(rpcBlock(tag(params[0]), !!params[1]));
    case "eth_getBlockByHash": {
      const want = String(params[0]).toLowerCase();
      for (let h = head(); h >= Math.max(0, head() - 2000); h--) if (blockHash(h) === want) return ok(rpcBlock(h, !!params[1]));
      return ok(want === GENESIS ? rpcBlock(0, !!params[1]) : null);
    }
    case "eth_gasPrice":
      return ok("0x3b9aca0e");
    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `method ${method} not supported by the stand-in` } };
  }
}

const server = createServer((req, res) => {
  try {
    route(req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: "stand-in error" });
  }
});
function route(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  if (req.method === "OPTIONS") {
    res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET,POST,HEAD" });
    return res.end();
  }
  if (p === "/__control") {
    for (const k of ["blockscout", "qubo", "rpc", "instance", "safe"]) if (url.searchParams.has(k)) ctl[k] = url.searchParams.get(k);
    for (const k of ["mismatch", "unindexed", "ahead", "wrongobj"]) {
      if (url.searchParams.has("clear")) ctl[k].clear();
      if (url.searchParams.has(k)) ctl[k].add(Number(url.searchParams.get(k)));
    }
    if (url.searchParams.has("reset")) ctl.reset = url.searchParams.get("reset") === "1";
    if (url.searchParams.has("finstuck")) ctl.finstuck = url.searchParams.get("finstuck") === "1";
    if (url.searchParams.has("gaps")) ctl.gaps = url.searchParams.get("gaps") === "1";
    if (url.searchParams.has("freeze")) {
      ctl.frozen = url.searchParams.get("freeze") === "1";
      ctl.frozenAt = Date.now() / 1000;
    }
    return json(res, 200, { ...ctl, mismatch: [...ctl.mismatch], unindexed: [...ctl.unindexed], ahead: [...ctl.ahead], wrongobj: [...ctl.wrongobj], head: head(), finalized: finalized() });
  }
  if (p === "/rpc" && req.method === "POST") {
    if (ctl.rpc === "down") return json(res, 503, { error: "rpc down" });
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const r = JSON.parse(body);
      json(res, 200, Array.isArray(r) ? r.map(rpc) : rpc(r));
    });
    return;
  }
  if (p.startsWith("/api/v2/")) {
    if (ctl.blockscout === "down") return json(res, 503, { message: "Service Unavailable" });
    // blockscout=hang: accept the request and never answer (a hung upstream), to test shutdown bounds.
    if (ctl.blockscout === "hang") return;
    if (p === "/api/v2/stats")
      return json(res, 200, { average_block_time: 9730, finalized_block_number: finalized(), total_blocks: String(head() + 1), total_transactions: "4200000", gas_prices: null, network_utilization_percentage: 12.5 });
    if (p === "/api/v2/blocks") {
      const before = url.searchParams.has("block_number") ? Number(url.searchParams.get("block_number")) : head() + 1;
      const top = Math.min(before - 1, head());
      const items = [];
      for (let h = top; items.length < 50 && h >= 1; h--) if (!late(h)) items.push(bsBlock(h));
      return json(res, 200, { items, next_page_params: items.length === 50 ? { block_number: items[49].height, items_count: 50 } : null });
    }
    let m = /^\/api\/v2\/blocks\/(\d+)\/withdrawals$/.exec(p);
    if (m) {
      const h = Number(m[1]);
      const b = rpcBlock(h, false);
      if (!b) return json(res, 404, { message: "Not found" });
      return json(res, 200, {
        items: b.withdrawals.map((w) => ({ index: Number(BigInt(w.index)), amount: String(BigInt(w.amount) * GWEI), validator_index: Number(BigInt(w.validatorIndex)), block_number: h, receiver: { hash: w.address } })),
        next_page_params: null,
      });
    }
    m = /^\/api\/v2\/blocks\/(\d+|0x[0-9a-fA-F]{64})$/.exec(p);
    if (m) {
      let h = /^\d+$/.test(m[1]) ? Number(m[1]) : -1;
      if (h < 0) for (let x = head(); x >= head() - 2000; x--) if (blockHash(x) === m[1].toLowerCase()) h = x;
      if (h < 1 || h > head() || ctl.unindexed.has(h) || late(h)) return json(res, 404, { message: "Not found" });
      return json(res, 200, bsBlock(h));
    }
    return json(res, 404, { message: "Not found" });
  }
  const q = /^\/v1\/blocks\/(\d+)\/qubo(\/instance)?$/.exec(p);
  if (q) {
    if (ctl.qubo === "down") return json(res, 503, { error: "unavailable" });
    const h = Number(q[1]);
    if (h > head() || h < 1) return json(res, 404, { error: "not_found" });
    if (!q[2]) return json(res, 200, quboMeta(h));
    return sendInstance(req, res, h);
  }
  json(res, 404, { error: "no route" });
}
server.listen(PORT, "127.0.0.1", () => console.log(`QMS stand-in on http://127.0.0.1:${PORT} (head ${head()}, finalized ${finalized()}) — synthetic data`));
