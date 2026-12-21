"use client";
import { useSyncExternalStore } from "react";

/** One shared 1 s ticker for every relative time and pending timer on the page. */
let now = Date.now();
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(cb: () => void) {
  subs.add(cb);
  if (!timer)
    timer = setInterval(() => {
      now = Date.now();
      subs.forEach((s) => s());
    }, 1000);
  return () => {
    subs.delete(cb);
    if (!subs.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** Current time in ms, updated every second. Returns 0 during server rendering. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now, () => 0);
}

const noop = () => () => {};
/**
 * False during server rendering and hydration, true afterwards. Live data
 * (store, query cache) is gated on it so a Suspense boundary that hydrates
 * after data arrived still matches the server HTML.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(noop, () => true, () => false);
}
