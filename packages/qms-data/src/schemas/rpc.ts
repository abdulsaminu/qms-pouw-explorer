import { z } from "zod";
import { address, hex32, hexData, observed, quantity } from "./common.js";

/**
 * Execution-layer block header as returned by eth_getBlockBy*. Only fields
 * the explorer uses are required. Note: on QMS, difficulty, nonce and mixHash
 * are always zero in the header; the PoUW values come from Blockscout.
 */
export const rpcWithdrawal = z.looseObject({
  index: quantity,
  validatorIndex: quantity,
  address,
  /** gwei */
  amount: quantity,
});

export const rpcTransaction = z.looseObject({
  hash: hex32,
  from: address,
  to: address.nullable(),
  value: quantity,
  gas: quantity,
  type: quantity.optional(),
  blockNumber: quantity.nullable(),
  transactionIndex: quantity.nullable(),
  ...observed("chainId", "nonce", "maxFeePerGas", "maxPriorityFeePerGas", "accessList", "input", "r", "s", "yParity", "v", "blockHash", "gasPrice", "blockTimestamp"),
});

export const rpcBlock = z.looseObject({
  hash: hex32,
  parentHash: hex32,
  number: quantity,
  timestamp: quantity,
  miner: address,
  gasUsed: quantity,
  gasLimit: quantity,
  baseFeePerGas: quantity.optional(),
  difficulty: quantity,
  nonce: hexData,
  mixHash: hex32.optional(),
  extraData: hexData.optional(),
  size: quantity.optional(),
  stateRoot: hex32.optional(),
  transactionsRoot: hex32.optional(),
  receiptsRoot: hex32.optional(),
  sha3Uncles: hex32.optional(),
  withdrawalsRoot: hex32.optional(),
  parentBeaconBlockRoot: hex32.optional(),
  requestsHash: hex32.optional(),
  blobGasUsed: quantity.optional(),
  excessBlobGas: quantity.optional(),
  /** Trimmed in some Phase 1 samples, so only "a string" is required. */
  logsBloom: z.string().optional(),
  uncles: z.array(hex32),
  transactions: z.union([z.array(hex32), z.array(rpcTransaction)]),
  withdrawals: z.array(rpcWithdrawal).optional(),
});
export type RawRpcBlock = z.infer<typeof rpcBlock>;

export const rpcFeeHistory = z.looseObject({
  oldestBlock: quantity,
  baseFeePerGas: z.array(quantity),
  gasUsedRatio: z.array(z.number()),
  reward: z.array(z.array(quantity)).optional(),
  ...observed("baseFeePerBlobGas", "blobGasUsedRatio"),
});
export type RawFeeHistory = z.infer<typeof rpcFeeHistory>;

export const rpcReceipt = z.looseObject({
  transactionHash: hex32,
  blockHash: hex32,
  blockNumber: quantity,
  status: quantity,
  gasUsed: quantity,
  effectiveGasPrice: quantity,
  from: address,
  to: address.nullable(),
  contractAddress: address.nullable(),
  logs: z.array(
    z.looseObject({
      address,
      topics: z.array(hex32),
      data: hexData,
      ...observed("blockHash", "blockNumber", "blockTimestamp", "transactionHash", "transactionIndex", "logIndex", "removed"),
    }),
  ),
  ...observed("type", "cumulativeGasUsed", "logsBloom", "transactionIndex"),
});
export type RawReceipt = z.infer<typeof rpcReceipt>;
