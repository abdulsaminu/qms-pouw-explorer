"use client";
import { useQuery } from "@tanstack/react-query";
import { isQmsDataError } from "@qms-pouw/qms-data";
import { useMemo } from "react";
import { blockscout, rpc, tracked } from "@/lib/live/clients";
import { useLive, toListBlock, type ListBlock } from "@/lib/live/store";
import { CADENCE } from "@/lib/network";
import { useHydrated } from "@/lib/clock";

/** Polling queries run only in the leading (or solo) tab; followers receive the data over BroadcastChannel. */
const usePolls = () => useLive((s) => s.role !== "follower");

/** Hides query data until hydration has finished (see useHydrated). */
function gated<T extends { data: unknown }>(q: T, hydrated: boolean): T {
  return hydrated ? q : { ...q, data: undefined };
}

/**
 * Network-level queries. TanStack Query de-duplicates them across components
 * and pauses refetchInterval while the tab is hidden (Phase 2 cadences).
 */
export function useHead() {
  const socket = useLive((s) => s.socket);
  const hydrated = useHydrated();
  const polls = usePolls();
  const q = useQuery({
    queryKey: ["rpc", "head"],
    enabled: polls,
    queryFn: () => tracked("rpc", () => rpc.blockNumber()),
    // Socket pushes the head; polling is the fallback (every 5 s) and a slow safety net (30 s).
    refetchInterval: socket === "open" ? 30_000 : CADENCE.headFallback,
    staleTime: 2_000,
  });
  return gated(q, hydrated);
}

export function useFinalized() {
  const hydrated = useHydrated();
  const polls = usePolls();
  const q = useQuery({
    queryKey: ["rpc", "finalized"],
    enabled: polls,
    queryFn: () => tracked("rpc", () => rpc.finalizedHeight()),
    refetchInterval: CADENCE.finalized,
    staleTime: 5_000,
  });
  return gated(q, hydrated);
}

export function useStats() {
  const hydrated = useHydrated();
  const polls = usePolls();
  const q = useQuery({
    queryKey: ["blockscout", "stats"],
    enabled: polls,
    queryFn: () => tracked("blockscout", () => blockscout.stats()),
    refetchInterval: CADENCE.stats,
    staleTime: 15_000,
  });
  return gated(q, hydrated);
}

/** Chain id and genesis hash, checked on load and every 10 min. */
export function useGenesisCheck() {
  const polls = usePolls();
  return useQuery({
    queryKey: ["rpc", "genesis"],
    enabled: polls,
    queryFn: async () => {
      try {
        await tracked("rpc", () => rpc.assertNetwork());
        useLive.getState().setGenesis("ok");
        return true;
      } catch (e) {
        if (isQmsDataError(e) && e.kind === "chain_mismatch") {
          useLive.getState().setGenesis("reset", e.message);
          return false;
        }
        useLive.getState().setGenesis("unknown");
        throw e;
      }
    },
    refetchInterval: CADENCE.genesisCheck,
    staleTime: CADENCE.genesisCheck,
    retry: (n, e) => !(isQmsDataError(e) && e.kind === "chain_mismatch") && n < 3,
  });
}

const EMPTY: Record<number, never> = {};

/** The recent window, newest first, prepared for display. */
export function useWindowBlocks(limit?: number): ListBlock[] {
  const live = useLive((s) => s.blocks);
  const hydrated = useHydrated();
  const blocks = hydrated ? live : EMPTY;
  const finalized = useFinalized().data ?? null;
  return useMemo(() => {
    const list = Object.values(blocks)
      .sort((a, b) => b.raw.height - a.raw.height)
      .map((e) => toListBlock(e, finalized));
    return limit ? list.slice(0, limit) : list;
  }, [blocks, finalized, limit]);
}

/** Latest enriched difficulty in the window. */
export function useLatestDifficulty(): bigint | null {
  const list = useWindowBlocks(60);
  return list.find((b) => b.difficulty != null)?.difficulty ?? null;
}
