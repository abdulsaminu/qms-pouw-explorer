import { createPublicClient, defineChain, http, type PublicClient } from "viem";
import { z } from "zod";
import type { NetworkConfig } from "../config.js";
import { QmsDataError, type DriftHandler } from "../errors.js";
import { normaliseHeader, type BlockHeader } from "../normalise.js";
import { hex32, quantity, validate } from "../schemas/common.js";
import { rpcBlock, rpcFeeHistory, rpcReceipt, type RawFeeHistory, type RawReceipt, type RawRpcBlock } from "../schemas/rpc.js";
import { hexToBigInt, hexToNumber } from "../units.js";
import type { FetchFn } from "../http.js";

export type BlockRef = number | bigint | "latest" | "safe" | "finalized" | "earliest" | `0x${string}`;

export interface RpcClientOptions {
  /** Injected fetch (tests, proxies). */
  fetch?: FetchFn;
  onDrift?: DriftHandler;
  /** Retries after the first attempt (viem, with exponential back-off). Default 2. */
  retries?: number;
  timeoutMs?: number;
}

/** viem chain definition for the configured network. */
export const qmsChain = (cfg: NetworkConfig) =>
  defineChain({
    id: cfg.chainId,
    name: cfg.name,
    nativeCurrency: { name: "QMS", symbol: "QMS", decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } },
  });

/**
 * JSON-RPC client over viem's batching HTTP transport. Results are taken
 * raw (`client.request`) and validated with zod before normalisation, so a
 * change in the QMS response shape is caught at this boundary.
 *
 * Call budget (about 10 calls per minute per tab) is set by the polling
 * schedule of the app layer, not here.
 */
export function createRpcClient(cfg: NetworkConfig, o: RpcClientOptions = {}) {
  const client: PublicClient = createPublicClient({
    chain: qmsChain(cfg),
    transport: http(cfg.rpcUrl, {
      batch: { wait: 10 },
      retryCount: o.retries ?? 2,
      retryDelay: 250,
      timeout: o.timeoutMs ?? 15_000,
      ...(o.fetch ? { fetchFn: o.fetch as typeof globalThis.fetch } : {}),
    }),
  });

  async function call<T>(method: string, params: unknown[], schema: z.ZodType<T>, endpoint = method): Promise<T> {
    let raw: unknown;
    try {
      raw = await client.request({ method: method as "eth_chainId", params: params as never });
    } catch (e) {
      throw wrapViemError(e, endpoint);
    }
    return validate(schema, raw, { source: "rpc", endpoint, onDrift: o.onDrift });
  }

  const ref = (b: BlockRef): string => (typeof b === "number" || typeof b === "bigint" ? `0x${b.toString(16)}` : b);

  async function rawBlock(b: BlockRef, fullTx = false): Promise<RawRpcBlock> {
    const isHash = typeof b === "string" && /^0x[0-9a-fA-F]{64}$/.test(b);
    const method = isHash ? "eth_getBlockByHash" : "eth_getBlockByNumber";
    const endpoint = `${method}(${typeof b === "string" ? b : b.toString()})`;
    const res = await call(method, [isHash ? b : ref(b), fullTx], rpcBlock.nullable(), endpoint);
    if (res == null) throw new QmsDataError("not_found", "rpc", endpoint, `Block ${String(b)} was not found`);
    return res;
  }

  return {
    viem: client,
    async chainId(): Promise<number> {
      return hexToNumber(await call("eth_chainId", [], quantity));
    },
    async blockNumber(): Promise<number> {
      return hexToNumber(await call("eth_blockNumber", [], quantity));
    },
    rawBlock,
    async header(b: BlockRef): Promise<BlockHeader> {
      return normaliseHeader(await rawBlock(b));
    },
    async finalizedHeight(): Promise<number> {
      return normaliseHeader(await rawBlock("finalized")).height;
    },
    /** Finalized and head heights read in one batched HTTP request, so their difference is meaningful. */
    async finalizedAndHead(): Promise<{ finalized: number; head: number }> {
      const [finalized, head] = await Promise.all([this.finalizedHeight(), this.blockNumber()]);
      return { finalized, head };
    },
    /**
     * Head, safe and finalized heights read in one batched HTTP request. A tag
     * the node does not answer is null; the head must be readable.
     */
    async heights(): Promise<{ head: number; safe: number | null; finalized: number | null }> {
      const tag = (t: "safe" | "finalized") => rawBlock(t).then((b) => normaliseHeader(b).height, () => null);
      const [head, safe, finalized] = await Promise.all([this.blockNumber(), tag("safe"), tag("finalized")]);
      return { head, safe, finalized };
    },
    async safeHeight(): Promise<number> {
      return normaliseHeader(await rawBlock("safe")).height;
    },
    async genesisHash(): Promise<string> {
      return (await rawBlock(0)).hash.toLowerCase();
    },
    /** Throws chain_mismatch when the endpoint serves another chain or a reset network. */
    async assertNetwork(): Promise<void> {
      const id = await this.chainId();
      if (id !== cfg.chainId)
        throw new QmsDataError("chain_mismatch", "rpc", "eth_chainId", `RPC serves chain ${id}, expected ${cfg.chainId}`, {
          expected: String(cfg.chainId),
          actual: String(id),
        });
      const g = await this.genesisHash();
      if (g !== cfg.genesisHash.toLowerCase())
        throw new QmsDataError("chain_mismatch", "rpc", "eth_getBlockByNumber(0x0)", "Genesis hash changed: the network was reset", {
          expected: cfg.genesisHash,
          actual: g,
        });
    },
    async feeHistory(blocks: number, newest: BlockRef = "latest", percentiles: number[] = [25, 50, 75]): Promise<RawFeeHistory> {
      return call("eth_feeHistory", [`0x${blocks.toString(16)}`, ref(newest), percentiles], rpcFeeHistory);
    },
    async receipt(txHash: string): Promise<RawReceipt> {
      const r = await call("eth_getTransactionReceipt", [validate(hex32, txHash, { source: "rpc", endpoint: "input" })], rpcReceipt.nullable());
      if (!r) throw new QmsDataError("not_found", "rpc", "eth_getTransactionReceipt", `Receipt for ${txHash} not found`);
      return r;
    },
    async balance(addr: string, at: BlockRef = "latest"): Promise<bigint> {
      return hexToBigInt(await call("eth_getBalance", [addr, ref(at)], quantity));
    },
    async gasPrice(): Promise<bigint> {
      return hexToBigInt(await call("eth_gasPrice", [], quantity));
    },
    async maxPriorityFeePerGas(): Promise<bigint> {
      return hexToBigInt(await call("eth_maxPriorityFeePerGas", [], quantity));
    },
  };
}
export type RpcClient = ReturnType<typeof createRpcClient>;

function wrapViemError(e: unknown, endpoint: string): QmsDataError {
  if (e instanceof QmsDataError) return e;
  const err = e as { name?: string; status?: number; code?: number; shortMessage?: string; message?: string; cause?: unknown };
  const name = err.name ?? "";
  const msg = err.shortMessage ?? err.message ?? "RPC request failed";
  if (name === "AbortError" || /abort/i.test(name)) return new QmsDataError("aborted", "rpc", endpoint, `${endpoint} was cancelled`, { cause: e });
  if (err.status === 429 || err.code === 429) return new QmsDataError("rate_limited", "rpc", endpoint, msg, { status: 429, cause: e });
  if (name === "HttpRequestError" && err.status) return new QmsDataError("http", "rpc", endpoint, msg, { status: err.status, cause: e });
  if (name === "HttpRequestError" || name === "TimeoutError") return new QmsDataError("network", "rpc", endpoint, msg, { cause: e });
  if (typeof err.code === "number") return new QmsDataError("rpc", "rpc", endpoint, msg, { rpcCode: err.code, cause: e });
  return new QmsDataError("network", "rpc", endpoint, msg, { cause: e });
}
