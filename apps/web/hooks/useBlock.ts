"use client";
import { useQuery } from "@tanstack/react-query";
import { isEnriched, isQmsDataError, mergeBlock, normaliseHeader, type PoUWBlock, type RawBsBlock, type RawRpcBlock } from "@qms-pouw/qms-data";
import { useMemo } from "react";
import { blockscout, rpc, tracked } from "@/lib/live/clients";
import { awaitingIndex, explorerInterval, nearHead } from "@/lib/blockRefetch";
import { useFinalized, useHead } from "./useNetwork";
import { useQuboMeta } from "./useQubo";
import { serverView } from "./hydration";
import { useHydrated } from "@/lib/clock";

export interface BlockInitial {
  rpc: RawRpcBlock;
  explorer: RawBsBlock | null;
  fetchedMs: number;
}

export function useBlockDetail(height: number, initial?: BlockInitial | null, opts: { qubo?: boolean; next?: boolean } = {}) {
  const fin = useFinalized();
  const head = useHead();
  const finalized = fin.data ?? null;
  const isFinal = finalized != null && height <= finalized;
  const near = nearHead(height, head.data ?? null);
  // Per height: the page component stays mounted when navigating between blocks.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const firstFetch = useMemo(() => Date.now(), [height]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const finalSince = useMemo(() => (isFinal ? Date.now() : null), [height, isFinal]);

  const rpcRaw = useQuery({
    queryKey: ["rpc", "block", height, "full"],
    queryFn: () => tracked("rpc", () => rpc.rawBlock(height, true)),
    ...(initial ? { initialData: initial.rpc, initialDataUpdatedAt: initial.fetchedMs } : {}),
    staleTime: isFinal ? Infinity : 10_000,
    retry: (n, e) => !(isQmsDataError(e) && e.kind === "not_found") && n < 1,
  });
  const bsRaw = useQuery({
    queryKey: ["blockscout", "block", height],
    queryFn: ({ signal }) => tracked("blockscout", () => blockscout.block(height, signal)),
    ...(initial?.explorer ? { initialData: initial.explorer, initialDataUpdatedAt: initial.fetchedMs } : {}),
    staleTime: (q) => (q.state.data && isEnriched(q.state.data) && isFinal ? Infinity : 5_000),
    refetchInterval: (q) =>
      explorerInterval({ data: q.state.data, error: q.state.error, nearHead: near, firstMs: firstFetch, finalSinceMs: finalSince, now: Date.now() }),
    enabled: rpcRaw.isSuccess || rpcRaw.isError,
  });
  // When this page first read Blockscout's current finality. Finality never reverts, so later
  // re-reads (enrichment) must not postpone the comparison with the RPC tag.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const explorerFinalityMs = useMemo(() => bsRaw.dataUpdatedAt || null, [height, bsRaw.data?.finality]);
  const meta = useQuboMeta(height, { enabled: !!opts.qubo && rpcRaw.isSuccess, finalized: isFinal });

  // Withdrawals paid in block N+1 (for the reconciliation strip).
  const headH = head.data ?? null;
  const nextRaw = useQuery({
    queryKey: ["rpc", "block", height + 1, "header"],
    enabled: !!opts.next && headH != null && height + 1 <= headH,
    queryFn: () => tracked("rpc", () => rpc.header(height + 1)),
    staleTime: isFinal ? Infinity : 10_000,
  });

  // Render from what the server rendered until hydration finishes (live finding 3).
  const hydrated = useHydrated();
  const rpcQ = serverView(rpcRaw, hydrated, initial?.rpc);
  const bsQ = serverView(bsRaw, hydrated, initial?.explorer ?? undefined);
  const nextQ = serverView(nextRaw, hydrated);

  const block: PoUWBlock | null = useMemo(() => {
    if (!rpcQ.data) return null;
    // Before hydration completes, render only what the server had (initial data, finality unknown).
    return mergeBlock({ header: normaliseHeader(rpcQ.data), explorer: bsQ.data ?? null, qubo: meta.data?.raw ?? null, finalizedHeight: finalized, explorerFinalityMs, finalizedFetchedMs: fin.dataUpdatedAt || null });
  }, [rpcQ.data, bsQ.data, explorerFinalityMs, meta.data, finalized, fin.dataUpdatedAt]);

  return {
    block,
    raw: rpcQ.data ?? null,
    rpcQ,
    bsQ,
    /** Blockscout has not indexed this new block yet; re-checks are scheduled. */
    indexing: awaitingIndex(bsQ.error, bsQ.errorUpdatedAt, near, firstFetch),
    meta,
    nextQ,
    head: headH,
    finalized,
    finalityKnown: finalized != null,
    firstSeenMs: firstFetch,
    fetched: { finalized: fin.dataUpdatedAt || null, rpc: rpcQ.dataUpdatedAt || null, blockscout: bsQ.dataUpdatedAt || null, qubo: meta.data?.fetchedMs ?? null },
  };
}
export type BlockDetailData = ReturnType<typeof useBlockDetail>;
