import { describe, expect, it } from "vitest";
import {
  createBlockscoutClient,
  createQuboClient,
  createRpcClient,
  readRateLimitHeaders,
  request,
  retryDelayAfter429,
  QMS_TESTNET_2,
  QmsDataError,
  TokenBucket,
  type DriftReport,
} from "../src/index.js";
import { body, json, mockFetch, rpcEnvelope, rpcServer, virtualClock } from "./helpers.js";

const catchErr = async (p: Promise<unknown>): Promise<QmsDataError> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof QmsDataError) return e;
    throw e;
  }
  throw new Error("expected a QmsDataError");
};

async function rpcMethods() {
  const r = async (f: string) => (await rpcEnvelope(`rpc/${f}`)).result;
  const blocks: Record<string, unknown> = {
    latest: await r("eth_getBlockByNumber_latest.json"),
    finalized: await r("eth_getBlockByNumber_finalized.json"),
    safe: await r("eth_getBlockByNumber_safe.json"),
    "0x0": await r("eth_getBlockByNumber_genesis.json"),
    "0x2bef4": await r("eth_getBlockByNumber_179956_fullTx.json"),
  };
  return {
    eth_chainId: () => "0x4c18",
    eth_blockNumber: () => "0x2bf12",
    eth_getBlockByNumber: ([tag]: unknown[]) => blocks[String(tag)] ?? null,
    eth_getBlockByHash: () => blocks["0x2bef4"],
    eth_feeHistory: async () => r("eth_feeHistory.json"),
    eth_getTransactionReceipt: async () => r("eth_getTransactionReceipt.json"),
    eth_getBalance: () => "0xde0b6b3a7640000",
    eth_gasPrice: () => "0x3b9aca0e",
  };
}

describe("rpc client", () => {
  it("chain id, head, finalized, safe, genesis and a header by number and hash", async () => {
    const m = await rpcMethods();
    const feeHistory = await m.eth_feeHistory();
    const receipt = await m.eth_getTransactionReceipt();
    const f = rpcServer({ ...m, eth_feeHistory: () => feeHistory, eth_getTransactionReceipt: () => receipt });
    const rpc = createRpcClient(QMS_TESTNET_2, { fetch: f });
    expect(await rpc.chainId()).toBe(19480);
    expect(await rpc.blockNumber()).toBe(0x2bf12);
    expect(await rpc.finalizedHeight()).toBe(179984);
    expect(await rpc.safeHeight()).toBe(179984);
    expect(await rpc.genesisHash()).toBe(QMS_TESTNET_2.genesisHash);
    const h = await rpc.header(179956);
    expect(h.hash).toBe("0x7cb4fcf780a149d9014bbd921fa84329b9e84323504920570619614f8a79bddf");
    expect((await rpc.header(h.hash as `0x${string}`)).height).toBe(179956);
    await expect(rpc.assertNetwork()).resolves.toBeUndefined();
    expect((await rpc.feeHistory(5)).baseFeePerGas.length).toBeGreaterThan(0);
    expect((await rpc.receipt("0x" + "1".repeat(64))).status).toBe("0x1");
    expect(await rpc.balance("0x0000000000000000000000000000000000000101")).toBe(10n ** 18n);
  });

  it("batches concurrent calls into one HTTP request", async () => {
    const f = rpcServer(await rpcMethods());
    const rpc = createRpcClient(QMS_TESTNET_2, { fetch: f });
    const [a, b, c] = await Promise.all([rpc.chainId(), rpc.blockNumber(), rpc.finalizedHeight()]);
    expect([a, b, c]).toEqual([19480, 0x2bf12, 179984]);
    expect(f.calls.length).toBe(1);
    expect(Array.isArray(JSON.parse(String(f.calls[0]!.init?.body)))).toBe(true);
  });

  it("finalizedAndHead reads both heights in one HTTP request", async () => {
    const f = rpcServer(await rpcMethods());
    const rpc = createRpcClient(QMS_TESTNET_2, { fetch: f });
    expect(await rpc.finalizedAndHead()).toEqual({ finalized: 179984, head: 0x2bf12 });
    expect(f.calls.length).toBe(1);
  });

  it("heights reads head, safe and finalized in one HTTP request; an unanswered tag is null", async () => {
    const m = await rpcMethods();
    const f = rpcServer({ ...m, eth_getBlockByNumber: ([t]) => m.eth_getBlockByNumber([t === "safe" ? "finalized" : t]) });
    expect(await createRpcClient(QMS_TESTNET_2, { fetch: f }).heights()).toEqual({ head: 0x2bf12, safe: 179984, finalized: 179984 });
    expect(f.calls.length).toBe(1);
    const noSafe = rpcServer({ ...m, eth_getBlockByNumber: ([t]) => (t === "safe" ? null : m.eth_getBlockByNumber([t])) });
    expect(await createRpcClient(QMS_TESTNET_2, { fetch: noSafe, retries: 0 }).heights()).toEqual({ head: 0x2bf12, safe: null, finalized: 179984 });
    const down = mockFetch(() => new Response("x", { status: 503 }));
    expect((await catchErr(createRpcClient(QMS_TESTNET_2, { fetch: down, retries: 0 }).heights())).kind).toBe("http");
  });

  it("detects a network reset (genesis hash changed) and a wrong chain", async () => {
    const m = await rpcMethods();
    const genesis = { ...(m.eth_getBlockByNumber(["0x0"]) as object), hash: "0x" + "ab".repeat(32) };
    const reset = createRpcClient(QMS_TESTNET_2, { fetch: rpcServer({ ...m, eth_getBlockByNumber: ([t]) => (t === "0x0" ? genesis : m.eth_getBlockByNumber([t])) }) });
    const e = await catchErr(reset.assertNetwork());
    expect(e.kind).toBe("chain_mismatch");
    expect(e.extra.actual).toBe("0x" + "ab".repeat(32));
    const other = createRpcClient(QMS_TESTNET_2, { fetch: rpcServer({ ...m, eth_chainId: () => "0x1" }) });
    expect((await catchErr(other.assertNetwork())).kind).toBe("chain_mismatch");
  });

  it("null block is not_found; JSON-RPC error is rpc; malformed block is schema", async () => {
    const m = await rpcMethods();
    const rpc = createRpcClient(QMS_TESTNET_2, { fetch: rpcServer(m), retries: 0 });
    expect((await catchErr(rpc.header(999_999_999))).kind).toBe("not_found");
    const failing = createRpcClient(QMS_TESTNET_2, {
      retries: 0,
      fetch: rpcServer({
        eth_blockNumber: () => {
          throw Object.assign(new Error("limit exceeded"), { code: -32005 });
        },
      }),
    });
    const e = await catchErr(failing.blockNumber());
    expect(e.kind).toBe("rpc");
    expect(e.extra.rpcCode).toBe(-32005);
    const bad = createRpcClient(QMS_TESTNET_2, { retries: 0, fetch: rpcServer({ ...m, eth_getBlockByNumber: () => ({ hash: "nope" }) }) });
    const se = await catchErr(bad.header(1));
    expect(se.kind).toBe("schema");
    expect(se.source).toBe("rpc");
  });

  it("HTTP 5xx is retried, then reported as http", async () => {
    let n = 0;
    const f = mockFetch(() => {
      n++;
      return new Response("busy", { status: 503 });
    });
    const rpc = createRpcClient(QMS_TESTNET_2, { fetch: f, retries: 1 });
    const e = await catchErr(rpc.blockNumber());
    expect(["http", "network"]).toContain(e.kind);
    expect(n).toBe(2);
  });
});

describe("blockscout client", () => {
  const clock = () => virtualClock(1_000_000);

  it("blocks page with cursor, block, withdrawals (attoQMS) and stats", async () => {
    const list = await body("blockscout/blocks_list.json");
    const blk = await body("blockscout/block_179956_enriched.json");
    const wd = await body("blockscout/block_179957_withdrawals.json");
    const stats = await body("blockscout/stats.json");
    const f = mockFetch((url) => {
      if (url.includes("/blocks?type=block")) return json(list);
      if (url.endsWith("/blocks/179957/withdrawals")) return json(wd);
      if (url.endsWith("/blocks/179956")) return json(blk);
      if (url.endsWith("/stats")) return json(stats, 200, { "x-ratelimit-remaining": "250" });
      return json({ message: "Not found" }, 404);
    });
    const bs = createBlockscoutClient(QMS_TESTNET_2, { fetch: f, clock: clock() });
    const page = await bs.blocks();
    expect(page.items[0]!.height).toBe(179986);
    expect(page.next).toBe((list as { next_page_params: { block_number: number } }).next_page_params.block_number);
    await bs.blocks({ cursor: 1000 });
    expect(f.calls.at(-1)!.url).toBe("https://testnet.qmsscan.io/api/v2/blocks?type=block&block_number=1000");
    expect((await bs.block(179956)).reward_breakdown?.miner).toBe("34638071008000000000");
    const w = await bs.blockWithdrawals(179957);
    expect(w.reduce((a, x) => a + x.amount, 0n)).toBe(37_112_218_937_000_000_000n);
    expect((await bs.stats()).finalized_block_number).toBe(179984);
    expect((await catchErr(bs.block(5))).kind).toBe("not_found");
  });

  it("429 pauses the bucket until x-ratelimit-reset, then succeeds", async () => {
    const stats = await body("blockscout/stats.json");
    let n = 0;
    const c = clock();
    const f = mockFetch(() => (++n === 1 ? json({}, 429, { "x-ratelimit-reset": "48618", "x-ratelimit-remaining": "0" }) : json(stats)));
    const bs = createBlockscoutClient(QMS_TESTNET_2, { fetch: f, clock: c });
    const t0 = c.now();
    expect((await bs.stats()).finalized_block_number).toBe(179984);
    expect(n).toBe(2);
    expect(c.now() - t0).toBeGreaterThanOrEqual(48_618);
  });

  it("5xx retried with back-off; 4xx (other than 404/429) not retried", async () => {
    const stats = await body("blockscout/stats.json");
    let n = 0;
    const c = clock();
    const bs = createBlockscoutClient(QMS_TESTNET_2, { fetch: mockFetch(() => (++n < 3 ? new Response("x", { status: 502 }) : json(stats))), clock: c, random: () => 0 });
    await bs.stats();
    expect(n).toBe(3);
    expect(c.slept.filter((ms) => ms === 500 || ms === 1000)).toEqual([500, 1000]);
    let m = 0;
    const e422 = await await422();
    const bs2 = createBlockscoutClient(QMS_TESTNET_2, { fetch: mockFetch(() => (m++, json(e422, 422))), clock: clock() });
    const e = await catchErr(bs2.stats());
    expect(e).toMatchObject({ kind: "http", extra: { status: 422 } });
    expect(m).toBe(1);
  });

  it("network failure becomes a network error after retries", async () => {
    const bs = createBlockscoutClient(QMS_TESTNET_2, {
      fetch: mockFetch(() => Promise.reject(new TypeError("Failed to fetch"))),
      clock: clock(),
      retries: 1,
    });
    const e = await catchErr(bs.stats());
    expect(e.kind).toBe("network");
    expect(e.retryable).toBe(true);
  });

  it("schema error and drift report", async () => {
    const blk = (await body("blockscout/block_179956_enriched.json")) as Record<string, unknown>;
    const drift: DriftReport[] = [];
    const bs = createBlockscoutClient(QMS_TESTNET_2, {
      fetch: mockFetch((u) => (u.endsWith("/1") ? json({ ...blk, height: "one" }) : json({ ...blk, solver_seed: "0x1" }))),
      clock: clock(),
      onDrift: (d) => drift.push(d),
    });
    expect((await catchErr(bs.block(1))).kind).toBe("schema");
    await bs.block(179956);
    expect(drift).toEqual([{ source: "blockscout", endpoint: "GET /api/v2/blocks/{n}", unknownKeys: ["solver_seed"] }]);
  });

  it("abort signal cancels a request", async () => {
    const ac = new AbortController();
    ac.abort();
    const bs = createBlockscoutClient(QMS_TESTNET_2, { fetch: mockFetch(() => json({})), clock: clock() });
    expect((await catchErr(bs.stats(ac.signal))).kind).toBe("aborted");
  });
});

describe("token bucket", () => {
  it("caps the rate at 4 requests per second after the burst", async () => {
    const c = virtualClock(0);
    const b = new TokenBucket(4, 8, c);
    for (let i = 0; i < 20; i++) await b.take();
    expect(c.now()).toBeGreaterThanOrEqual(3_000); // 12 tokens beyond the burst at 4/s
    expect(c.now()).toBeLessThan(3_600);
  });

  it("reads x-ratelimit-reset as milliseconds and ignores -1 or malformed values", () => {
    const h = (o: Record<string, string>) => new Headers(o);
    expect(readRateLimitHeaders(h({ "x-ratelimit-limit": "300", "x-ratelimit-remaining": "0", "x-ratelimit-reset": "48618" }))).toEqual({
      limit: 300,
      remaining: 0,
      resetMs: 48_618,
      retryAfterMs: null,
    });
    expect(readRateLimitHeaders(h({ "x-ratelimit-reset": "-1", "x-ratelimit-remaining": "-1" }))).toMatchObject({ resetMs: null, remaining: null });
    expect(readRateLimitHeaders(h({ "x-ratelimit-reset": "soon" })).resetMs).toBeNull();
    expect(readRateLimitHeaders(h({ "retry-after": "7" })).retryAfterMs).toBe(7_000);
    expect(readRateLimitHeaders(h({ "retry-after": new Date(10_000).toUTCString() }), 4_000).retryAfterMs).toBe(6_000);
  });

  it("bounds every 429 wait to [1 s, 60 s], with back-off when the server gives no usable value", () => {
    const none = { limit: null, remaining: null, resetMs: null, retryAfterMs: null };
    expect(retryDelayAfter429({ ...none, resetMs: 48_618 }, 0)).toBe(48_618);
    expect(retryDelayAfter429({ ...none, resetMs: 9_999_999 }, 0)).toBe(60_000);
    expect(retryDelayAfter429({ ...none, resetMs: 0 }, 0)).toBe(1_000);
    expect(retryDelayAfter429({ ...none, retryAfterMs: 3_000 }, 0)).toBe(3_000);
    expect([0, 1, 2, 3, 4].map((a) => retryDelayAfter429(none, a))).toEqual([5_000, 10_000, 20_000, 40_000, 60_000]);
  });
});

describe("429 handling", () => {
  it("retries at most twice, then reports rate_limited with the wait", async () => {
    let n = 0;
    const c = virtualClock(0);
    const bs = createBlockscoutClient(QMS_TESTNET_2, { fetch: mockFetch(() => (n++, json({}, 429, { "x-ratelimit-reset": "-1" }))), clock: c });
    const e = await catchErr(bs.stats());
    expect(e.kind).toBe("rate_limited");
    expect(n).toBe(3);
    expect(c.now()).toBeGreaterThanOrEqual(5_000 + 10_000); // fallback back-off, no usable reset
    expect(e.extra.retryAfterMs).toBe(20_000);
  });

  it("without a token bucket the request still waits the bounded delay before retrying", async () => {
    const stats = await body("blockscout/stats.json");
    let n = 0;
    const c = virtualClock(0);
    const res = await request("https://example.invalid/stats", "GET /stats", {
      source: "blockscout",
      fetch: mockFetch(() => (++n === 1 ? json({}, 429, { "retry-after": "2" }) : json(stats))),
      clock: c,
    });
    expect(res.ok).toBe(true);
    expect(n).toBe(2);
    expect(c.slept).toEqual([2_000]);
  });
});

describe("qubo client (proxy contract)", () => {
  it("URLs carry the full genesis hash", () => {
    const q = createQuboClient(QMS_TESTNET_2);
    expect(q.metadataUrl(179956)).toBe("/api/qubo/0xd6cc3645464c52b28689279443579352b41211474f0ed14b1fb9115b341cc8dc/179956");
    expect(q.instanceUrl(179956)).toBe("/api/qubo/0xd6cc3645464c52b28689279443579352b41211474f0ed14b1fb9115b341cc8dc/179956/instance");
    expect(() => q.metadataUrl(-1)).toThrow(RangeError);
  });

  it("metadata parses; 404 is not_found; a different block is rejected", async () => {
    const meta = (await body("qubo/v1_blocks_179956_qubo.json")) as Record<string, unknown>;
    const nf = await body("qubo/v1_blocks_999999999_qubo_404.json");
    const f = mockFetch((u) => (u.endsWith("/179956") ? json(meta) : u.endsWith("/1") ? json({ ...meta }) : json(nf, 404)));
    const q = createQuboClient(QMS_TESTNET_2, { fetch: f, retries: 0 });
    expect((await q.metadata(179956)).objective_value).toBe("-46745639729622942012");
    expect((await catchErr(q.metadata(999_999_999))).kind).toBe("not_found");
    expect((await catchErr(q.metadata(1))).kind).toBe("schema");
  });

  it("instance: passes gzip bytes through with Content-Length; refuses a Content-Encoding", async () => {
    const hdr = (await body("qubo/v1_blocks_179956_qubo_instance_headers.json")) as { headers: Record<string, string> };
    const gz = new Uint8Array([0x1f, 0x8b, 8, 0, 1, 2, 3]);
    const f = mockFetch((u, init) => {
      if (u.includes("/2/")) return new Response(gz, { headers: { "content-encoding": "gzip" } });
      return new Response(init?.method === "HEAD" ? null : gz, {
        headers: { "content-type": hdr.headers["content-type"]!, "content-length": hdr.headers["content-length"]! },
      });
    });
    const q = createQuboClient(QMS_TESTNET_2, { fetch: f, retries: 0 });
    expect(await q.instanceSize(179956)).toBe(Number(hdr.headers["content-length"]));
    const d = await q.instance(179956);
    expect(d.contentLength).toBe(Number(hdr.headers["content-length"]));
    expect(new Uint8Array(await new Response(d.body).arrayBuffer())).toEqual(gz);
    expect((await catchErr(q.instance(2))).message).toMatch(/Content-Encoding/);
    // A server that streams chunked drops Content-Length; the proxy's own header still gives the size.
    const chunked = createQuboClient(QMS_TESTNET_2, { fetch: mockFetch(() => new Response(gz, { headers: { "x-instance-bytes": "7" } })), retries: 0 });
    expect((await chunked.instance(1)).contentLength).toBe(7);
  });
});

async function await422() {
  return body("blockscout/error_422_blocks_finalized.json");
}
