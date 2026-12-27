"use client";
import { useQuery } from "@tanstack/react-query";
import { genesisKey, quboSummary } from "@qms-pouw/qms-data";
import { qubo, tracked } from "@/lib/live/clients";
import { NETWORK } from "@/lib/network";
import { useHydrated } from "@/lib/clock";
import { serverView } from "./hydration";

/**
 * QUBO metadata for one block, on demand, through this explorer's proxy.
 * Finalized metadata never changes, so it is cached for the session.
 * The instance itself (~4.3 MB) is never fetched here: only by user action
 * (see lib/verification.ts).
 */
export function useQuboMeta(height: number | null | undefined, opts: { enabled?: boolean; finalized?: boolean } = {}) {
  const hydrated = useHydrated();
  const q = useQuery({
    queryKey: ["qubo", "meta", genesisKey(NETWORK), height],
    enabled: height != null && (opts.enabled ?? true),
    queryFn: async ({ signal }) => {
      const raw = await tracked("qubo", () => qubo.metadata(height!, signal));
      return { raw, summary: quboSummary(raw), fetchedMs: Date.now() };
    },
    staleTime: opts.finalized ? Infinity : 10_000,
    gcTime: 10 * 60_000,
  });
  return serverView(q, hydrated);
}
