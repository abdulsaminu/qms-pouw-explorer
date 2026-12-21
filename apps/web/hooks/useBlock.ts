"use client";
import { useQuery, type Query } from "@tanstack/react-query";
import { isEnriched, isQmsDataError, mergeBlock, normaliseHeader, type PoUWBlock, type RawBsBlock, type RawRpcBlock } from "@qms-pouw/qms-data";
import { useMemo } from "react";
import { blockscout, rpc, tracked } from "@/lib/live/clients";
import { CADENCE } from "@/lib/network";
import { useFinalized, useHead } from "./useNetwork";
import { useQuboMeta } from "./useQubo";

export interface BlockInitial {
  rpc: RawRpcBlock;
  explorer: RawBsBlock | null;
  fetchedMs: number;
}

/**
 * Enrichment re-checks for a pending block: +10, +20, +40, +60 s after it was
 * first fetched here, then stop ("Still pending" offers Check again).
 */
function enrichmentInterval(q: Query<RawBsBlock, Error, RawBsBlock, readonly unknown[]>): number | false {
  const d = q.state.data;
  if (!d || isEnriched(d)) return false;
  const first = (q.meta as { first?: number } | undefined)?.first ?? q.state.dataUpdatedAt;
  const age = Date.now() - first;
  const next = CADENCE.enrichment.find((o) => o > age);
  return next != null ? next - age : false;
}

export function useBlockDetail(height: number, initial?: BlockInitial | null, opts: { qubo?: boolean; next?: boolean } = {}) {
  const fin = useFinalized();
  const head = useHead();
  const finalized = fin.data ?? null;
  const isFinal = finalized != null && height <= finalized;
  const firstFetch = useMemo(() => Date.now(), []);

  const rpcQ = useQuery({
    queryKey: ["rpc", "block", height, "full"],
    queryFn: () => tracked("rpc", () => rpc.rawBlock(height, true)),
    ...(initial ? { initialData: initial.rpc, initialDataUpdatedAt: initial.fetchedMs } : {}),
    staleTime: isFinal ? Infinity : 10_000,
    retry: (n, e) => !(isQmsDataError(e) && e.kind === "not_found") && n < 1,
  });
  const bsQ = useQuery({
    queryKey: ["blockscout", "block", height],
    queryFn: ({ signal }) => tracked("blockscout", () => blockscout.block(height, signal)),
    ...(initial?.explorer ? { initialData: initial.explorer, initialDataUpdatedAt: initial.fetchedMs } : {}),
    staleTime: (q) => (q.state.data && isEnriched(q.state.data) && isFinal ? Infinity : 5_000),
    refetchInterval: enrichmentInterval,
    meta: { first: firstFetch },
    enabled: rpcQ.isSuccess || rpcQ.isError,
  });
  const meta = useQuboMeta(height, { enabled: !!opts.qubo && rpcQ.isSuccess, finalized: isFinal });

  // Withdrawals paid in block N+1 (for the reconciliation strip).
  const headH = head.data ?? null;
  const nextQ = useQuery({
    queryKey: ["rpc", "block", height + 1, "header"],
    enabled: !!opts.next && headH != null && height + 1 <= headH,
    queryFn: () => tracked("rpc", () => rpc.header(height + 1)),
    staleTime: isFinal ? Infinity : 10_000,
  });

  const block: PoUWBlock | null = useMemo(() => {
    if (!rpcQ.data) return null;
    // Before hydration completes, render only what the server had (initial data, finality unknown).
    return mergeBlock({ header: normaliseHeader(rpcQ.data), explorer: bsQ.data ?? null, qubo: meta.data?.raw ?? null, finalizedHeight: finalized });
  }, [rpcQ.data, bsQ.data, meta.data, finalized]);

  return {
    block,
    raw: rpcQ.data ?? null,
    rpcQ,
    bsQ,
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
