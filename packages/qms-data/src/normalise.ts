import { gweiToAtto, hexToBigInt, hexToNumber } from "./units.js";
import type { RawRpcBlock } from "./schemas/rpc.js";
import type { RawBsBlock, RawBsStats } from "./schemas/blockscout.js";
import type { RawQuboMeta } from "./schemas/qubo.js";

// ---------------------------------------------------------------- types

/** Canonical execution header fields (source: RPC). */
export interface BlockHeader {
  height: number;
  hash: string;
  parentHash: string;
  /** Unix seconds. */
  timestamp: number;
  /** Fee recipient (`miner` in the header). */
  feeRecipient: string;
  gasUsed: bigint;
  gasLimit: bigint;
  baseFeePerGas: bigint | null;
  txCount: number;
  parentBeaconBlockRoot: string | null;
  /** Withdrawals in this block, amounts converted from gwei to attoQMS. */
  withdrawals: Withdrawal[];
}

export interface Withdrawal {
  index: number;
  validatorIndex: number;
  address: string;
  amount: bigint;
}

/** PoUW fields, only present after Blockscout enrichment. */
export interface MiningInfo {
  difficulty: bigint;
  /** Winning nonce value as reported. Its meaning within the PoUW search is unconfirmed. */
  nonceValue: bigint;
}

/**
 * Reward allocation of this block (attoQMS), from Blockscout reward_breakdown.
 * Testnet 2 values are placeholder parameters.
 */
export interface RewardAllocation {
  newBlockReward: bigint;
  proofReward: bigint;
  finalizationReward: bigint;
  burntReward: bigint;
  /** newBlockReward + proofReward + finalizationReward + burntReward */
  grossAllocation: bigint;
  /** newBlockReward + proofReward + finalizationReward: what is paid out (net new issuance). */
  paidOut: bigint;
  /** Base fee burned (EIP-1559). */
  burntFees: bigint | null;
  /** Tips paid to the fee recipient in this block. */
  priorityFees: bigint | null;
  proofIncluded: boolean;
  placeholder: true;
}

export interface QuboSummary {
  instanceHash: string;
  objectiveValue: bigint;
  problemSize: number;
  solutionLength: number;
  solution: string;
  onesCount: number;
  beaconSlot: number;
  beaconBlockRoot: string;
  parentBlockRoot: string;
  executionBlockHash: string;
}

export type FinalityStatus = "finalized" | "unfinalized";
export type BlockState = "produced" | "enriched" | "finalized";

/**
 * hard: rests on a documented rule or our own calculation; a failure shows Mismatch.
 * diagnostic: observed testnet behaviour; a difference is recorded as a note only.
 */
export type CheckKind = "hard" | "diagnostic";
export type CheckResult = "pass" | "mismatch" | "not_available";

export interface CrossCheck {
  id:
    | "hash_blockscout"
    | "timestamp_blockscout"
    | "hash_qubo"
    | "height_qubo"
    | "parent_beacon_root_qubo"
    | "burnt_fees"
    | "finality_blockscout";
  kind: CheckKind;
  result: CheckResult;
  canonical: string | null;
  other: string | null;
  note?: string;
}

export interface PoUWBlock extends BlockHeader {
  state: BlockState;
  finality: FinalityStatus;
  /** reward_breakdown !== null && difficulty !== "0" */
  enriched: boolean;
  mining: MiningInfo | null;
  rewards: RewardAllocation | null;
  qubo: QuboSummary | null;
  checks: CrossCheck[];
  /** True when any hard check failed. Data is still shown. */
  mismatch: boolean;
  sources: { rpc: true; blockscout: boolean; qubo: boolean };
}

export interface NetworkHead {
  latest: number;
  finalized: number;
  safe: number | null;
  unfinalizedDepth: number;
  /** stats.average_block_time, ms */
  averageBlockTimeMs: number | null;
  /** Blockscout's finalized height, for a diagnostic comparison. */
  explorerFinalized: number | null;
}

// ------------------------------------------------------------ normalisers

export function normaliseHeader(raw: RawRpcBlock): BlockHeader {
  return {
    height: hexToNumber(raw.number),
    hash: raw.hash.toLowerCase(),
    parentHash: raw.parentHash.toLowerCase(),
    timestamp: hexToNumber(raw.timestamp),
    feeRecipient: raw.miner.toLowerCase(),
    gasUsed: hexToBigInt(raw.gasUsed),
    gasLimit: hexToBigInt(raw.gasLimit),
    baseFeePerGas: raw.baseFeePerGas ? hexToBigInt(raw.baseFeePerGas) : null,
    txCount: raw.transactions.length,
    parentBeaconBlockRoot: raw.parentBeaconBlockRoot?.toLowerCase() ?? null,
    withdrawals: (raw.withdrawals ?? []).map((w) => ({
      index: hexToNumber(w.index),
      validatorIndex: hexToNumber(w.validatorIndex),
      address: w.address.toLowerCase(),
      amount: gweiToAtto(hexToBigInt(w.amount)),
    })),
  };
}

/** The enrichment rule from Phase 1: is_pending_update is not a reliable signal. */
export const isEnriched = (b: Pick<RawBsBlock, "reward_breakdown" | "difficulty">): boolean => b.reward_breakdown !== null && b.difficulty !== "0";

export function miningInfo(b: RawBsBlock): MiningInfo | null {
  if (!isEnriched(b)) return null;
  return { difficulty: BigInt(b.difficulty), nonceValue: BigInt(b.nonce) };
}

export function rewardAllocation(b: RawBsBlock): RewardAllocation | null {
  const r = b.reward_breakdown;
  if (!r) return null;
  const newBlockReward = BigInt(r.miner);
  const proofReward = BigInt(r.finalization_proof);
  const finalizationReward = BigInt(r.finalization);
  const burntReward = BigInt(r.burnt);
  const paidOut = newBlockReward + proofReward + finalizationReward;
  return {
    newBlockReward,
    proofReward,
    finalizationReward,
    burntReward,
    grossAllocation: paidOut + burntReward,
    paidOut,
    burntFees: b.burnt_fees != null ? BigInt(b.burnt_fees) : null,
    priorityFees: b.priority_fee != null ? BigInt(b.priority_fee) : null,
    proofIncluded: proofReward > 0n,
    placeholder: true,
  };
}

export function quboSummary(m: RawQuboMeta): QuboSummary {
  let ones = 0;
  for (let i = 0; i < m.solution.length; i++) if (m.solution.charCodeAt(i) === 49) ones++;
  return {
    instanceHash: m.instance_hash.toLowerCase(),
    objectiveValue: BigInt(m.objective_value),
    problemSize: m.problem_size,
    solutionLength: m.solution_length,
    solution: m.solution,
    onesCount: ones,
    beaconSlot: m.beacon_slot,
    beaconBlockRoot: m.beacon_block_root.toLowerCase(),
    parentBlockRoot: m.parent_block_root.toLowerCase(),
    executionBlockHash: m.execution_block_hash.toLowerCase(),
  };
}

const check = (id: CrossCheck["id"], kind: CheckKind, canonical: string | null, other: string | null, note?: string): CrossCheck => ({
  id,
  kind,
  result: canonical == null || other == null ? "not_available" : canonical === other ? "pass" : "mismatch",
  canonical,
  other,
  ...(note ? { note } : {}),
});

export interface MergeInput {
  header: BlockHeader;
  explorer?: RawBsBlock | null | undefined;
  qubo?: RawQuboMeta | null | undefined;
  /** RPC finalized height at the time of merging. */
  finalizedHeight?: number | null | undefined;
  /**
   * When Blockscout's finality was first read and when the RPC finalized height was last read (ms).
   * With both, a finality conflict is only reported once a later RPC reading confirms it.
   */
  explorerFinalityMs?: number | null | undefined;
  finalizedFetchedMs?: number | null | undefined;
}

/** An RPC finalized reading must be this much newer than the Blockscout one to contradict it (covers requests in flight). */
export const FINALITY_CONFIRM_MS = 5_000;

/**
 * Merges the three sources into one PoUWBlock. Each field has one canonical
 * source; the others are used only for cross-checks. A failed check never
 * hides data: it sets `mismatch` and is listed in `checks`.
 */
export function mergeBlock({ header, explorer, qubo, finalizedHeight, explorerFinalityMs, finalizedFetchedMs }: MergeInput): PoUWBlock {
  const finality: FinalityStatus = finalizedHeight != null && header.height <= finalizedHeight ? "finalized" : "unfinalized";
  const enriched = explorer ? isEnriched(explorer) : false;
  const state: BlockState = finality === "finalized" ? "finalized" : enriched ? "enriched" : "produced";

  const checks: CrossCheck[] = [];
  if (explorer) {
    checks.push(check("hash_blockscout", "hard", header.hash, explorer.hash.toLowerCase()));
    checks.push(check("timestamp_blockscout", "hard", String(header.timestamp), String(Math.floor(Date.parse(explorer.timestamp) / 1000))));
    if (header.baseFeePerGas != null && explorer.burnt_fees != null)
      checks.push(
        // Diagnostic until validated on a broad block sample (Phase 4 review, decision 1).
        check("burnt_fees", "diagnostic", (header.baseFeePerGas * header.gasUsed).toString(), BigInt(explorer.burnt_fees).toString(), "base fee × gas used"),
      );
    // Blockscout may lag behind the RPC finalized tag (a diagnostic), but must never be ahead of it.
    // The two are read at different times, so an RPC reading that is not clearly newer proves nothing.
    const unconfirmed = explorerFinalityMs != null && finalizedFetchedMs != null && finalizedFetchedMs < explorerFinalityMs + FINALITY_CONFIRM_MS;
    if (explorer.finality === "finalized" && finality === "unfinalized" && unconfirmed)
      checks.push({ ...check("finality_blockscout", "diagnostic", finality, explorer.finality), result: "not_available", note: "waiting for a newer RPC finalized reading" });
    else if (explorer.finality === "finalized" && finality === "unfinalized")
      checks.push(check("finality_blockscout", "hard", finality, explorer.finality, "explorer reports finality the RPC tag does not"));
    else if (explorer.finality !== finality && finalizedHeight != null)
      checks.push({ ...check("finality_blockscout", "diagnostic", finality, explorer.finality), result: "mismatch", note: "explorer finality lags the RPC tag" });
    else if (finalizedHeight != null) checks.push(check("finality_blockscout", "diagnostic", finality, explorer.finality));
  }
  if (qubo) {
    checks.push(check("hash_qubo", "hard", header.hash, qubo.execution_block_hash.toLowerCase()));
    checks.push(check("height_qubo", "hard", String(header.height), String(qubo.block_number)));
    checks.push(check("parent_beacon_root_qubo", "hard", header.parentBeaconBlockRoot, qubo.parent_block_root.toLowerCase()));
  }

  return {
    ...header,
    state,
    finality,
    enriched,
    mining: explorer ? miningInfo(explorer) : null,
    rewards: explorer ? rewardAllocation(explorer) : null,
    qubo: qubo ? quboSummary(qubo) : null,
    checks,
    mismatch: checks.some((c) => c.kind === "hard" && c.result === "mismatch"),
    sources: { rpc: true, blockscout: !!explorer, qubo: !!qubo },
  };
}

export function networkHead(latest: number, finalized: number, safe?: number | null, stats?: RawBsStats | null): NetworkHead {
  return {
    latest,
    finalized,
    safe: safe ?? null,
    unfinalizedDepth: Math.max(0, latest - finalized),
    averageBlockTimeMs: stats?.average_block_time ?? null,
    explorerFinalized: stats?.finalized_block_number ?? null,
  };
}

// ------------------------------------------------------------ diagnostics

export interface WithdrawalReconciliation {
  kind: "diagnostic";
  /** observed behaviour, not a documented protocol rule */
  rule: "withdrawals in block N+1 equal the miner and proof shares of block N";
  result: "match" | "differs" | "not_available";
  blockHeight: number;
  expected: bigint | null;
  actual: bigint | null;
}

/**
 * Observed on Testnet 2: the withdrawals in block N+1, paid to block N's fee
 * recipient, total newBlockReward + proofReward of block N. Recorded, never
 * treated as a Mismatch.
 */
export function reconcileWithdrawals(blockN: Pick<PoUWBlock, "height" | "rewards" | "feeRecipient">, nextWithdrawals: readonly Withdrawal[] | null): WithdrawalReconciliation {
  const base = { kind: "diagnostic" as const, rule: "withdrawals in block N+1 equal the miner and proof shares of block N" as const, blockHeight: blockN.height };
  if (!blockN.rewards || !nextWithdrawals) return { ...base, result: "not_available", expected: null, actual: null };
  const expected = blockN.rewards.newBlockReward + blockN.rewards.proofReward;
  const actual = nextWithdrawals.filter((w) => w.address === blockN.feeRecipient).reduce((s, w) => s + w.amount, 0n);
  return { ...base, result: actual === expected ? "match" : "differs", expected, actual };
}
