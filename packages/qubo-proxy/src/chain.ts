import { createRpcClient, QMS_TESTNET_2, type NetworkConfig } from "@qms-pouw/qms-data";
import type { Now } from "./limits.js";

/** What the proxy needs to know about the chain. */
export interface ChainSource {
  head(): Promise<number>;
  finalized(): Promise<number>;
  /** Hash of block 0 as served by the RPC now. */
  genesis(): Promise<string>;
}

/** ChainSource backed by the qms-data RPC client. */
export function rpcChainSource(rpcUrl: string = QMS_TESTNET_2.rpcUrl, fetchFn?: typeof fetch): ChainSource {
  const cfg: NetworkConfig = { ...QMS_TESTNET_2, rpcUrl };
  const rpc = createRpcClient(cfg, fetchFn ? { fetch: fetchFn } : {});
  return { head: () => rpc.blockNumber(), finalized: () => rpc.finalizedHeight(), genesis: () => rpc.genesisHash() };
}

interface Entry<T> {
  value: T;
  at: number;
}

/**
 * In-memory view of the chain with time-to-live caching and single-flight
 * refresh. When the RPC fails, the last good value is used while it is
 * younger than `staleMs`; after that the value is unknown (null).
 */
export class ChainView {
  private head?: Entry<number>;
  private fin?: Entry<number>;
  private gen?: Entry<string>;
  private inflight = new Map<string, Promise<unknown>>();

  constructor(
    private readonly src: ChainSource,
    private readonly opts: { ttlMs: number; staleMs: number; genesisTtlMs: number },
    private readonly now: Now,
  ) {}

  headHeight(): Promise<number | null> {
    return this.read("head", () => this.head, (e) => (this.head = e), () => this.src.head(), this.opts.ttlMs);
  }
  finalizedHeight(): Promise<number | null> {
    return this.read("fin", () => this.fin, (e) => (this.fin = e), () => this.src.finalized(), this.opts.ttlMs);
  }
  liveGenesis(): Promise<string | null> {
    return this.read("gen", () => this.gen, (e) => (this.gen = e), async () => (await this.src.genesis()).toLowerCase(), this.opts.genesisTtlMs);
  }

  private async read<T>(key: string, get: () => Entry<T> | undefined, set: (e: Entry<T>) => void, load: () => Promise<T>, ttl: number): Promise<T | null> {
    const cur = get();
    const age = cur ? this.now() - cur.at : Infinity;
    if (cur && age < ttl) return cur.value;
    let p = this.inflight.get(key) as Promise<T> | undefined;
    if (!p) {
      p = load().then((value) => {
        set({ value, at: this.now() });
        return value;
      });
      this.inflight.set(key, p);
      void p.finally(() => this.inflight.delete(key)).catch(() => {});
    }
    try {
      return await p;
    } catch {
      return cur && age < Math.max(ttl, this.opts.staleMs) ? cur.value : null;
    }
  }
}
