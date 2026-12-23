"use client";
import { useHydrated } from "@/lib/clock";
import { useLive, type SourceHealth, type SourceKey } from "@/lib/live/store";

/**
 * Hydration safety (live finding 3, React #418).
 *
 * The server renders every live region in its "nothing known yet" state. A
 * Suspense boundary can hydrate after a request has already failed, and if
 * the client then renders "Unavailable" the HTML no longer matches. Until
 * hydration has finished, components must see exactly what the server saw:
 * unknown health, no errors, and only the data the server itself had.
 */
const BLANK: SourceHealth = { status: "unknown", lastOkMs: null, lastError: null, lastErrorMs: null };
const BLANK_ALL: Record<SourceKey, SourceHealth> = { rpc: BLANK, blockscout: BLANK, qubo: BLANK };

export function useHealth(): Record<SourceKey, SourceHealth> {
  const health = useLive((s) => s.health);
  return useHydrated() ? health : BLANK_ALL;
}

interface QueryLike {
  data: unknown;
  error: unknown;
  isError: boolean;
  isPending: boolean;
  isSuccess: boolean;
  status: string;
}

/** A query result as the server rendered it: `serverData` (if any), no error. */
export function serverView<Q extends QueryLike>(q: Q, hydrated: boolean, serverData?: Q["data"]): Q {
  if (hydrated) return q;
  const has = serverData !== undefined;
  return { ...q, data: serverData, error: null, isError: false, isSuccess: has, isPending: !has, status: has ? "success" : "pending" };
}
