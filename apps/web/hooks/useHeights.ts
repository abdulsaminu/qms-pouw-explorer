"use client";
import { useQuery } from "@tanstack/react-query";
import { rpc, tracked } from "@/lib/live/clients";
import { useLive } from "@/lib/live/store";
import { CADENCE } from "@/lib/network";
import { useHydrated } from "@/lib/clock";
import { serverView } from "./hydration";

/**
 * Head, safe and finalized, read together every 10 s while the Finality page
 * is open and visible. Separate from the shared finalized poll, which other
 * tabs follow and which does not need the safe height.
 */
export function useHeights() {
  const hydrated = useHydrated();
  const reset = useLive((s) => s.genesis === "reset");
  const q = useQuery({
    queryKey: ["rpc", "heights"],
    enabled: !reset,
    queryFn: () => tracked("rpc", () => rpc.heights()),
    refetchInterval: CADENCE.finalized,
    staleTime: 5_000,
  });
  return serverView(q, hydrated);
}
