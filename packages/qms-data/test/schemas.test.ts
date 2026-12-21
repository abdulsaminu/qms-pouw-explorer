/**
 * Schema contract: every Phase 1 response sample parses with its schema and
 * produces no drift report. Samples are used as committed; only the "_"
 * annotations added during reconnaissance are removed.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { isQmsDataError, schemas, type DriftReport } from "../src/index.js";
import { body, sample } from "./helpers.js";

const s = schemas;

const RESPONSES: [string, z.ZodType][] = [
  ["rpc/eth_blockNumber.json", s.quantity],
  ["rpc/eth_chainId.json", s.quantity],
  ["rpc/eth_gasPrice.json", s.quantity],
  ["rpc/eth_maxPriorityFeePerGas.json", s.quantity],
  ["rpc/eth_getBalance_latest.json", s.quantity],
  ["rpc/eth_getBalance_block10000_archive.json", s.quantity],
  ["rpc/eth_getBlockByNumber_latest.json", s.rpcBlock],
  ["rpc/eth_getBlockByNumber_finalized.json", s.rpcBlock],
  ["rpc/eth_getBlockByNumber_safe.json", s.rpcBlock],
  ["rpc/eth_getBlockByNumber_genesis.json", s.rpcBlock],
  ["rpc/eth_getBlockByNumber_179956_fullTx.json", s.rpcBlock],
  ["rpc/eth_getBlockByHash.json", s.rpcBlock],
  ["rpc/eth_getTransactionByHash.json", s.rpcTransaction],
  ["rpc/eth_getTransactionReceipt.json", s.rpcReceipt],
  ["rpc/eth_feeHistory.json", s.rpcFeeHistory],
  ["rpc/web3_clientVersion.json", z.string()],
  ["blockscout/block_179956_enriched.json", s.bsBlock],
  ["blockscout/block_179953_unenriched.json", s.bsBlock],
  ["blockscout/blocks_list.json", s.bsBlockList],
  ["blockscout/blocks_historical_cursor_1000.json", s.bsBlockList],
  ["blockscout/address_0x101_blocks_validated.json", s.bsBlockList],
  ["blockscout/block_179957_withdrawals.json", s.bsWithdrawalList],
  ["blockscout/withdrawals_list.json", s.bsWithdrawalList],
  ["blockscout/address_0x101_withdrawals.json", s.bsWithdrawalList],
  ["blockscout/stats.json", s.bsStats],
  ["blockscout/error_422_blocks_finalized.json", s.bsErrorBody],
  ["qubo/v1_blocks_179956_qubo.json", s.quboMeta],
  ["qubo/v1_blocks_1_qubo.json", s.quboMeta],
  ["qubo/v1_blocks_999999999_qubo_404.json", s.quboErrorBody],
];

/** Samples that are not used by these packages, or are evidence notes rather than responses. */
const NOT_SCHEMA_CHECKED: Record<string, string> = {
  "blockscout/address_0x101.json": "address page; not used by the data layer",
  "blockscout/block_179956_transactions.json": "transactions are linked to qmsscan.io, not rendered here",
  "blockscout/transaction_detail.json": "transactions are linked to qmsscan.io, not rendered here",
  "blockscout/transactions_list.json": "transactions are linked to qmsscan.io, not rendered here",
  "blockscout/config_backend_version.json": "shown on /about/data in a later stage",
  "blockscout/main_page_indexing_status.json": "shown on /about/data in a later stage",
  "blockscout/websocket_blocks_new_block.json": "summary of a socket frame; covered by the socket test",
  "qubo/cors_test_from_docs_origin.json": "evidence note (CORS behaviour)",
  "qubo/v1_blocks_179956_qubo_instance_headers.json": "evidence note (instance headers); covered by the qubo client test",
  "rpc/batch_eth_getBlockByNumber.json": "evidence note (batch support); batching is exercised by the rpc client test",
  "rpc/websocket_attempt.json": "evidence note (RPC WebSocket did not open)",
};

describe("schema contract against Phase 1 samples", () => {
  it.each(RESPONSES)("%s parses with no drift", async (file, schema) => {
    const drift: DriftReport[] = [];
    const data = await body(file);
    const parsed = s.validate(schema, data, { source: "rpc", endpoint: file, onDrift: (r) => drift.push(r) });
    expect(parsed).toBeDefined();
    expect(drift).toEqual([]);
  });

  it("every sample file is either schema-checked or listed with a reason", async () => {
    const all = (await import("./sample-index.js")).SAMPLE_FILES;
    const covered = new Set([...RESPONSES.map((r) => r[0]), ...Object.keys(NOT_SCHEMA_CHECKED)]);
    expect(all.filter((f) => !covered.has(f))).toEqual([]);
    expect(all.length).toBe(RESPONSES.length + Object.keys(NOT_SCHEMA_CHECKED).length);
  });

  it("reports a new field without failing", async () => {
    const data = { ...((await body("blockscout/block_179956_enriched.json")) as object), quantum_bonus: "1" };
    const drift: DriftReport[] = [];
    const parsed = s.validate(s.bsBlock, data, { source: "blockscout", endpoint: "GET /api/v2/blocks/{n}", onDrift: (r) => drift.push(r) });
    expect(parsed.height).toBe(179956);
    expect(drift).toEqual([{ source: "blockscout", endpoint: "GET /api/v2/blocks/{n}", unknownKeys: ["quantum_bonus"] }]);
  });

  it("reports new fields inside list items and nested objects", async () => {
    const list = (await body("blockscout/blocks_list.json")) as { items: Record<string, unknown>[] };
    list.items[0]!.reward_breakdown = { ...(list.items[0]!.reward_breakdown as object), staking: "0" };
    const drift: DriftReport[] = [];
    s.validate(s.bsBlockList, list, { source: "blockscout", endpoint: "GET /api/v2/blocks", onDrift: (r) => drift.push(r) });
    expect(drift[0]?.unknownKeys).toEqual(["items[].reward_breakdown.staking"]);
  });

  it("a missing or malformed required field is a schema error naming the path", async () => {
    const meta = { ...((await body("qubo/v1_blocks_179956_qubo.json")) as Record<string, unknown>) };
    delete meta.objective_value;
    const err = (() => {
      try {
        s.validate(s.quboMeta, meta, { source: "qubo", endpoint: "GET qubo metadata" });
      } catch (e) {
        return e;
      }
    })();
    expect(isQmsDataError(err) && err.kind).toBe("schema");
    expect(isQmsDataError(err) && err.extra.issues?.[0]?.path).toBe("objective_value");

    const bad = { ...((await body("qubo/v1_blocks_179956_qubo.json")) as Record<string, unknown>), solution: "012" };
    expect(() => s.validate(s.quboMeta, bad, { source: "qubo", endpoint: "x" })).toThrow(/only 0 and 1/);
    const short = { ...((await body("qubo/v1_blocks_179956_qubo.json")) as Record<string, unknown>), solution_length: 1023 };
    expect(() => s.validate(s.quboMeta, short, { source: "qubo", endpoint: "x" })).toThrow(/solution_length/);
  });

  it("socket sample: pushed blocks arrive before enrichment", async () => {
    const w = (await sample("blockscout/websocket_blocks_new_block.json")) as { block_summary: { difficulty: string; reward_breakdown: null } };
    expect(w.block_summary.difficulty).toBe("0");
    expect(w.block_summary.reward_breakdown).toBeNull();
  });
});
