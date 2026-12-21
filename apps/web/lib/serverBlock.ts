import { unstable_cache } from "next/cache";
import { createBlockscoutClient, createRpcClient, genesisKey, type RawBsBlock, type RawRpcBlock } from "@qms-pouw/qms-data";
import { serverNetwork } from "./network";

/**
 * Server-side data for block pages. Only finalized blocks are prefetched and
 * cached (they cannot change); anything else renders client-side and updates
 * live. All failures fall back to client rendering.
 */
const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("server prefetch timeout")), ms))]);

function clients() {
  const cfg = serverNetwork();
  return { cfg, rpc: createRpcClient(cfg, { retries: 0, timeoutMs: 4000 }), bs: createBlockscoutClient(cfg, { retries: 0, timeoutMs: 4000 }) };
}

export async function resolveTag(tag: "latest" | "finalized"): Promise<number | null> {
  try {
    const { rpc } = clients();
    return await withTimeout(tag === "latest" ? rpc.blockNumber() : rpc.finalizedHeight(), 4000);
  } catch {
    return null;
  }
}

export interface ServerBlock {
  rpc: RawRpcBlock;
  explorer: RawBsBlock | null;
  fetchedMs: number;
}

/** Cached per genesis and height for a day; throws (so nothing is cached) unless the block is finalized and enriched. */
const finalizedBlock = (genesis: string, height: number) =>
  unstable_cache(
    async (): Promise<ServerBlock> => {
      const { rpc, bs } = clients();
      const fin = await rpc.finalizedHeight();
      if (height > fin) throw new Error("not finalized");
      const [raw, explorer] = await Promise.all([rpc.rawBlock(height, true), bs.block(height)]);
      if (explorer.reward_breakdown === null) throw new Error("not enriched");
      return { rpc: raw, explorer, fetchedMs: Date.now() };
    },
    ["block", genesis, String(height)],
    { revalidate: 86_400, tags: [`block:${genesis}:${height}`] },
  )();

export async function prefetchBlock(height: number): Promise<ServerBlock | null> {
  try {
    return await withTimeout(finalizedBlock(genesisKey(serverNetwork()), height), 6000);
  } catch {
    return null;
  }
}
