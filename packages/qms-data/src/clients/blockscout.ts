import type { NetworkConfig } from "../config.js";
import type { DriftHandler } from "../errors.js";
import { requestJson, type FetchFn, type HttpOptions } from "../http.js";
import type { Withdrawal } from "../normalise.js";
import { TokenBucket, type Clock } from "../rateLimit.js";
import { validate } from "../schemas/common.js";
import { bsBlock, bsBlockList, bsStats, bsWithdrawalList, type RawBsBlock, type RawBsBlockList, type RawBsStats } from "../schemas/blockscout.js";

export interface BlockscoutClientOptions {
  fetch?: FetchFn;
  onDrift?: DriftHandler;
  /** Shared bucket; default 4 requests/s with a burst of 8. */
  bucket?: TokenBucket;
  clock?: Clock;
  retries?: number;
  timeoutMs?: number;
  random?: () => number;
}

export interface Page<T, C> {
  items: T[];
  /** Pass to the next call; null on the last page. */
  next: C | null;
}

/**
 * Blockscout REST client (QMS fork). 300 requests per ~60 s window are
 * allowed per client; the token bucket keeps this explorer at 4/s and pauses
 * on 429 until x-ratelimit-reset.
 */
export function createBlockscoutClient(cfg: NetworkConfig, o: BlockscoutClientOptions = {}) {
  const bucket = o.bucket ?? new TokenBucket(4, 8, o.clock);
  const http: HttpOptions = { source: "blockscout", fetch: o.fetch, bucket, clock: o.clock, retries: o.retries, timeoutMs: o.timeoutMs, random: o.random };
  const base = cfg.blockscoutApiUrl.replace(/\/$/, "");
  const get = (path: string, signal?: AbortSignal) => requestJson(base + path, `GET /api/v2${path.split("?")[0]}`, http, { signal });
  const ctx = (path: string) => ({ source: "blockscout" as const, endpoint: `GET /api/v2${path.split("?")[0]}`, onDrift: o.onDrift });

  return {
    bucket,
    /** Newest first. `cursor` is next_page_params.block_number from the previous page. */
    async blocks(opts: { cursor?: number; signal?: AbortSignal } = {}): Promise<Page<RawBsBlock, number>> {
      const path = `/blocks?type=block${opts.cursor != null ? `&block_number=${opts.cursor}` : ""}`;
      const r: RawBsBlockList = validate(bsBlockList, await get(path, opts.signal), ctx(path));
      return { items: r.items, next: r.next_page_params?.block_number ?? null };
    },
    async block(heightOrHash: number | string, signal?: AbortSignal): Promise<RawBsBlock> {
      const path = `/blocks/${heightOrHash}`;
      return validate(bsBlock, await get(path, signal), ctx("/blocks/{n}"));
    },
    /** Withdrawals in a block, amounts in attoQMS. */
    async blockWithdrawals(height: number, signal?: AbortSignal): Promise<Withdrawal[]> {
      const path = `/blocks/${height}/withdrawals`;
      const r = validate(bsWithdrawalList, await get(path, signal), ctx("/blocks/{n}/withdrawals"));
      return r.items.map((w) => ({
        index: w.index,
        validatorIndex: w.validator_index,
        address: (w.receiver?.hash ?? "").toLowerCase(),
        amount: BigInt(w.amount),
      }));
    },
    async stats(signal?: AbortSignal): Promise<RawBsStats> {
      return validate(bsStats, await get("/stats", signal), ctx("/stats"));
    },
  };
}
export type BlockscoutClient = ReturnType<typeof createBlockscoutClient>;
