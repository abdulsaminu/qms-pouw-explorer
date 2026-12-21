import { z } from "zod";
import { address, decimal, hex32, hexData, observed } from "./common.js";

/** The QMS fork of Blockscout adds `finality` and `reward_breakdown` to blocks. */
export const bsRewardBreakdown = z.looseObject({
  /** "New block reward" */
  miner: decimal,
  /** "Proof reward" */
  finalization_proof: decimal,
  /** "Finalization reward"; always "0" on Testnet 2 */
  finalization: decimal,
  /** "Burnt reward"; not paid out */
  burnt: decimal,
});

const addressRef = z.looseObject({
  hash: address,
  ...observed("ens_domain_name", "implementations", "is_contract", "is_scam", "is_verified", "metadata", "name", "private_tags", "proxy_type", "public_tags", "reputation", "watchlist_names"),
});

export const bsBlock = z.looseObject({
  height: z.int().nonnegative(),
  hash: hex32,
  parent_hash: hex32.optional(),
  timestamp: z.iso.datetime({ offset: true }),
  miner: addressRef,
  /** PoUW difficulty; "0" until the block is enriched */
  difficulty: decimal,
  /** PoUW winning nonce value, 0x-hex; zero until enriched */
  nonce: hexData,
  finality: z.enum(["finalized", "unfinalized"]),
  reward_breakdown: bsRewardBreakdown.nullable(),
  rewards: z.array(z.looseObject({ reward: decimal, type: z.string() })).optional(),
  burnt_fees: decimal.nullable(),
  priority_fee: decimal.nullable(),
  transaction_fees: decimal.nullable(),
  base_fee_per_gas: decimal.nullable(),
  gas_used: decimal,
  gas_limit: decimal,
  transactions_count: z.int().nonnegative(),
  withdrawals_count: z.int().nonnegative().nullish(),
  size: z.int().nonnegative().optional(),
  is_pending_update: z.boolean().optional(),
  type: z.string().optional(),
  ...observed("burnt_fees_percentage", "gas_target_percentage", "gas_used_percentage", "internal_transactions_count", "total_difficulty", "uncles_hashes"),
});
export type RawBsBlock = z.infer<typeof bsBlock>;

const nextPage = <T extends z.ZodRawShape>(shape: T) => z.looseObject(shape).nullable();

export const bsBlockList = z.looseObject({
  items: z.array(bsBlock),
  next_page_params: nextPage({ block_number: z.int() }),
});
export type RawBsBlockList = z.infer<typeof bsBlockList>;

export const bsWithdrawal = z.looseObject({
  index: z.int().nonnegative(),
  amount: decimal,
  validator_index: z.int(),
  block_number: z.int().optional(),
  receiver: addressRef.optional(),
  timestamp: z.iso.datetime({ offset: true }).optional(),
});
export const bsWithdrawalList = z.looseObject({
  items: z.array(bsWithdrawal),
  next_page_params: nextPage({ index: z.int() }),
});
export type RawBsWithdrawalList = z.infer<typeof bsWithdrawalList>;

export const bsStats = z.looseObject({
  /** milliseconds */
  average_block_time: z.number().nonnegative(),
  finalized_block_number: z.int().nonnegative(),
  total_blocks: decimal,
  total_transactions: decimal.optional(),
  total_addresses: decimal.optional(),
  gas_prices: z.looseObject({ slow: z.number(), average: z.number(), fast: z.number() }).nullable().optional(),
  network_utilization_percentage: z.number().optional(),
  ...observed(
    "coin_image", "coin_price", "coin_price_change_percentage", "gas_price_updated_at", "gas_prices_update_in", "gas_used_today",
    "market_cap", "secondary_coin_image", "secondary_coin_price", "static_gas_price", "transactions_today", "tvl",
  ),
});
export type RawBsStats = z.infer<typeof bsStats>;

/** Blockscout's error body (e.g. 422 for /blocks/finalized). */
export const bsErrorBody = z.looseObject({
  errors: z.array(z.looseObject({ title: z.string(), detail: z.string().optional(), source: z.looseObject({ pointer: z.string() }).optional() })).optional(),
  message: z.string().optional(),
});
