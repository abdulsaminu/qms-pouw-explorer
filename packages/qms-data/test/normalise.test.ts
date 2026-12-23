import { describe, expect, it } from "vitest";
import {
  attoToQmsExact,
  formatQms,
  isEnriched,
  mergeBlock,
  FINALITY_CONFIRM_MS,
  networkHead,
  normaliseHeader,
  reconcileWithdrawals,
  schemas as s,
  type RawBsBlock,
  type RawQuboMeta,
  type RawRpcBlock,
} from "../src/index.js";
import { body } from "./helpers.js";

const v = <T>(schema: { parse: (x: unknown) => T }, x: unknown) => schema.parse(x);

async function block179956() {
  const header = normaliseHeader(v<RawRpcBlock>(s.rpcBlock, await body("rpc/eth_getBlockByNumber_179956_fullTx.json")));
  const explorer = v<RawBsBlock>(s.bsBlock, await body("blockscout/block_179956_enriched.json"));
  const qubo = v<RawQuboMeta>(s.quboMeta, await body("qubo/v1_blocks_179956_qubo.json"));
  return { header, explorer, qubo };
}

describe("normaliseHeader", () => {
  it("block 179956: canonical header fields from RPC", async () => {
    const { header } = await block179956();
    expect(header).toMatchObject({
      height: 179956,
      hash: "0x7cb4fcf780a149d9014bbd921fa84329b9e84323504920570619614f8a79bddf",
      timestamp: Date.parse("2026-12-21T01:53:34Z") / 1000,
      feeRecipient: "0x0000000000000000000000000000000000000101",
      gasUsed: 46305n,
      baseFeePerGas: 7n,
      txCount: 1,
    });
    // Withdrawal amounts arrive in gwei and are converted to attoQMS.
    expect(header.withdrawals.map((w) => w.amount)).toEqual([34_638_073_008_000_000_000n, 4_948_296_286_000_000_000n]);
  });

  it("genesis block: no withdrawals, zero parent beacon root", async () => {
    const g = normaliseHeader(v<RawRpcBlock>(s.rpcBlock, await body("rpc/eth_getBlockByNumber_genesis.json")));
    expect(g.height).toBe(0);
    expect(g.hash).toBe("0xd6cc3645464c52b28689279443579352b41211474f0ed14b1fb9115b341cc8dc");
    expect(g.withdrawals).toEqual([]);
  });
});

describe("mergeBlock", () => {
  it("block 179956: finalized, enriched, every hard check passes", async () => {
    const { header, explorer, qubo } = await block179956();
    const b = mergeBlock({ header, explorer, qubo, finalizedHeight: 179984 });
    expect(b.state).toBe("finalized");
    expect(b.finality).toBe("finalized");
    expect(b.enriched).toBe(true);
    expect(b.mismatch).toBe(false);
    expect(b.mining).toEqual({ difficulty: 7305n, nonceValue: 0x416n });
    expect(b.checks.map((c) => [c.id, c.kind, c.result])).toEqual([
      ["hash_blockscout", "hard", "pass"],
      ["timestamp_blockscout", "hard", "pass"],
      ["burnt_fees", "diagnostic", "pass"],
      ["finality_blockscout", "diagnostic", "pass"],
      ["hash_qubo", "hard", "pass"],
      ["height_qubo", "hard", "pass"],
      ["parent_beacon_root_qubo", "hard", "pass"],
    ]);
    expect(b.sources).toEqual({ rpc: true, blockscout: true, qubo: true });
  });

  it("reward terms: gross allocation, paid out, burnt allocation kept separate", async () => {
    const { header, explorer } = await block179956();
    const r = mergeBlock({ header, explorer, finalizedHeight: 179984 }).rewards!;
    expect(r.newBlockReward).toBe(34_638_071_008_000_000_000n);
    expect(r.proofReward).toBe(2_474_147_929_000_000_000n);
    expect(r.finalizationReward).toBe(0n);
    expect(r.burntReward).toBe(12_370_739_646_000_000_000n);
    expect(r.paidOut).toBe(37_112_218_937_000_000_000n);
    expect(r.grossAllocation).toBe(49_482_958_583_000_000_000n);
    expect(r.burntFees).toBe(324_135n); // 7 × 46,305 (checked as a diagnostic)
    expect(r.placeholder).toBe(true);
    // Blockscout's "Miner Reward" equals paid-out allocation plus this block's tips.
    expect(BigInt((explorer.rewards ?? [])[0]!.reward)).toBe(r.paidOut + r.priorityFees!);
    expect(attoToQmsExact(r.paidOut)).toBe("37.112218937");
    expect(formatQms(r.grossAllocation, 6)).toBe("49.482958");
  });

  it("QUBO summary: objective as bigint, ones counted", async () => {
    const { header, explorer, qubo } = await block179956();
    const q = mergeBlock({ header, explorer, qubo }).qubo!;
    expect(q.objectiveValue).toBe(-46_745_639_729_622_942_012n);
    expect(q.problemSize).toBe(1024);
    expect(q.onesCount).toBe(qubo.solution.split("").filter((c) => c === "1").length);
  });

  it("unenriched block: produced state, no mining or reward data", async () => {
    const raw = v<RawBsBlock>(s.bsBlock, await body("blockscout/block_179953_unenriched.json"));
    expect(isEnriched(raw)).toBe(false);
    const { header, explorer } = await block179956();
    // Same block as the header, with the enrichment fields as they look before back-fill.
    const pending: RawBsBlock = { ...explorer, difficulty: "0", nonce: "0x0000000000000000", reward_breakdown: null, rewards: [], finality: "unfinalized" };
    const b = mergeBlock({ header, explorer: pending, finalizedHeight: 179950 });
    expect(b.state).toBe("produced");
    expect(b.mining).toBeNull();
    expect(b.rewards).toBeNull();
    expect(b.mismatch).toBe(false);
  });

  it("enriched but not finalized", async () => {
    const { header, explorer } = await block179956();
    const b = mergeBlock({ header, explorer: { ...explorer, finality: "unfinalized" }, finalizedHeight: 179950 });
    expect(b.state).toBe("enriched");
  });

  it("a hash disagreement sets mismatch but keeps every value", async () => {
    const { header, explorer, qubo } = await block179956();
    const b = mergeBlock({ header, explorer, qubo: { ...qubo, execution_block_hash: "0x" + "e".repeat(64) }, finalizedHeight: 179984 });
    expect(b.mismatch).toBe(true);
    expect(b.checks.find((c) => c.id === "hash_qubo")).toMatchObject({ kind: "hard", result: "mismatch", canonical: header.hash });
    expect(b.qubo?.objectiveValue).toBe(-46_745_639_729_622_942_012n);
    expect(b.mining?.difficulty).toBe(7305n);
  });

  it("explorer finality lagging the RPC tag is a diagnostic, not a mismatch", async () => {
    const { header, explorer } = await block179956();
    const b = mergeBlock({ header, explorer: { ...explorer, finality: "unfinalized" }, finalizedHeight: 179984 });
    expect(b.checks.find((c) => c.id === "finality_blockscout")).toMatchObject({ kind: "diagnostic", result: "mismatch" });
    expect(b.mismatch).toBe(false);
  });

  it("explorer finality ahead of the RPC tag is a hard mismatch", async () => {
    const { header, explorer } = await block179956();
    const b = mergeBlock({ header, explorer, finalizedHeight: 179950 });
    expect(b.checks.find((c) => c.id === "finality_blockscout")).toMatchObject({ kind: "hard", result: "mismatch" });
    expect(b.mismatch).toBe(true);
  });

  it("explorer finality ahead of an RPC reading that is not newer: waits, then a later reading decides", async () => {
    const { header, explorer } = await block179956();
    const at = (finalizedFetchedMs: number, finalizedHeight = 179950) =>
      mergeBlock({ header, explorer, finalizedHeight, explorerFinalityMs: 100_000, finalizedFetchedMs });
    const check = (b: ReturnType<typeof at>) => b.checks.find((c) => c.id === "finality_blockscout");
    for (const t of [91_000, 100_000, 100_000 + FINALITY_CONFIRM_MS - 1]) {
      expect(check(at(t))).toMatchObject({ kind: "diagnostic", result: "not_available" });
      expect(at(t).mismatch).toBe(false);
      expect(at(t).finality).toBe("unfinalized"); // the RPC tag stays canonical
    }
    expect(check(at(110_000, 179984))).toMatchObject({ result: "pass" });
    expect(check(at(100_000 + FINALITY_CONFIRM_MS))).toMatchObject({ kind: "hard", result: "mismatch" });
    expect(at(110_000).mismatch).toBe(true);
  });

  it("header only: produced, no checks", async () => {
    const { header } = await block179956();
    const b = mergeBlock({ header });
    expect(b.state).toBe("produced");
    expect(b.checks).toEqual([]);
    expect(b.sources).toEqual({ rpc: true, blockscout: false, qubo: false });
  });
});

describe("diagnostics and head", () => {
  it("withdrawals in 179957 equal the miner and proof shares of 179956 (observed behaviour)", async () => {
    const { header, explorer } = await block179956();
    const b = mergeBlock({ header, explorer, finalizedHeight: 179984 });
    const w = v(s.bsWithdrawalList, await body("blockscout/block_179957_withdrawals.json")).items.map((x) => ({
      index: x.index,
      validatorIndex: x.validator_index,
      address: x.receiver!.hash.toLowerCase(),
      amount: BigInt(x.amount),
    }));
    const r = reconcileWithdrawals(b, w);
    expect(r).toMatchObject({ kind: "diagnostic", result: "match", expected: 37_112_218_937_000_000_000n, actual: 37_112_218_937_000_000_000n });
    expect(reconcileWithdrawals(b, w.slice(0, 1)).result).toBe("differs");
    expect(reconcileWithdrawals(b, null).result).toBe("not_available");
  });

  it("network head: unfinalized depth from RPC tags; explorer height kept for comparison", async () => {
    const stats = v(s.bsStats, await body("blockscout/stats.json"));
    const latest = normaliseHeader(v<RawRpcBlock>(s.rpcBlock, await body("rpc/eth_getBlockByNumber_latest.json"))).height;
    const fin = normaliseHeader(v<RawRpcBlock>(s.rpcBlock, await body("rpc/eth_getBlockByNumber_finalized.json"))).height;
    const safe = normaliseHeader(v<RawRpcBlock>(s.rpcBlock, await body("rpc/eth_getBlockByNumber_safe.json"))).height;
    const h = networkHead(latest, fin, safe, stats);
    expect(h).toEqual({ latest: 179986, finalized: 179984, safe: 179984, unfinalizedDepth: 2, averageBlockTimeMs: stats.average_block_time, explorerFinalized: 179984 });
  });

  it("formatQms truncates and never rounds up", () => {
    expect(formatQms(37_112_223_567_499_953_695n, 6)).toBe("37.112223");
    expect(formatQms(999_999_999_999_999_999n, 2)).toBe("0.99");
    expect(formatQms(-1_500_000_000_000_000_000n, 1)).toBe("-1.5");
    expect(formatQms(1_234_567n * 10n ** 18n, 0, { group: true })).toBe("1,234,567");
    expect(attoToQmsExact(7n)).toBe("0.000000000000000007");
    expect(attoToQmsExact(10n ** 18n)).toBe("1");
  });
});
