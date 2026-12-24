"use client";
import type { RawBsBlock, RawBsStats } from "@qms-pouw/qms-data";
import type { FinalityLagSample, GenesisState, SourceHealth, SourceKey } from "./store";

/**
 * Multi-tab coordination (Phase 2; Step 4 review, D5).
 *
 * One visible tab per browser profile leads: it alone polls the network,
 * keeps the Blockscout socket, backfills the window and writes IndexedDB.
 * Other tabs follow, consuming the leader's updates over BroadcastChannel.
 *
 * - Leadership is a Web Lock. Only a visible tab asks for it; a tab that is
 *   hidden gives it up (or withdraws its request), so hidden tabs stay paused.
 * - When the leader closes or hides, the lock passes to a waiting visible tab.
 * - A follower that becomes visible sends "hello"; the leader answers with a
 *   snapshot, so it shows the current window at once.
 * - Without Web Locks or BroadcastChannel every tab works alone ("solo").
 *
 * Messages carry raw API strings only (no BigInt), so structured clone is safe.
 */
export type Role = "solo" | "leader" | "follower";

export interface Snapshot {
  head: number | null;
  headAt: number;
  finalized: number | null;
  /** Head read in the same RPC request as `finalized` (for the depth). */
  finalizedHead: number | null;
  finalizedAt: number;
  stats: RawBsStats | null;
  statsAt: number;
  blocks: RawBsBlock[];
  lags: FinalityLagSample[];
  health: Record<SourceKey, SourceHealth>;
  genesis: GenesisState;
  genesisDetail: string | null;
  backfillDone: boolean;
}

export type Message =
  | { type: "hello"; from: string }
  | { type: "snapshot"; to: string; snap: Snapshot }
  | { type: "head"; v: number; at: number }
  | { type: "finalized"; v: number; head: number | null; at: number }
  | { type: "stats"; v: RawBsStats; at: number }
  | { type: "blocks"; items: RawBsBlock[]; finalized: number | null }
  | { type: "lags"; v: FinalityLagSample[] }
  | { type: "health"; v: Record<SourceKey, SourceHealth> }
  | { type: "genesis"; v: GenesisState; detail: string | null }
  | { type: "backfill"; done: boolean }
  /** A follower's "Check again": the leader refetches the newest page. */
  | { type: "refresh" };

export interface Coordinator {
  readonly tabId: string;
  post(m: Message): void;
  stop(): void;
}

export const supportsCoordination = () =>
  typeof navigator !== "undefined" && !!navigator.locks && typeof BroadcastChannel !== "undefined";

export function startCoordinator(key: string, onRole: (r: Role) => void, onMessage: (m: Message) => void): Coordinator {
  const tabId = Math.random().toString(36).slice(2, 10);
  if (!supportsCoordination()) {
    onRole("solo");
    return { tabId, post() {}, stop() {} };
  }
  const ch = new BroadcastChannel(`qms-pouw:${key}`);
  ch.onmessage = (e: MessageEvent<Message>) => onMessage(e.data);
  const lockName = `qms-pouw-leader:${key}`;
  let release: (() => void) | null = null;
  let abort: AbortController | null = null;
  let stopped = false;

  const acquire = () => {
    if (stopped || release || abort) return;
    const ac = new AbortController();
    abort = ac;
    navigator.locks
      .request(lockName, { signal: ac.signal }, () => {
        abort = null;
        if (stopped || document.visibilityState !== "visible") return; // give it straight back
        onRole("leader");
        return new Promise<void>((res) => (release = res));
      })
      .catch(() => {
        /* AbortError: withdrew while waiting */
      })
      .finally(() => {
        if (abort === ac) abort = null;
        release = null;
        if (!stopped) {
          onRole("follower");
          if (document.visibilityState === "visible") queueMicrotask(acquire);
        }
      });
  };
  const yieldLock = () => {
    if (release) release();
    else if (abort) abort.abort();
  };
  const onVis = () => (document.visibilityState === "visible" ? acquire() : yieldLock());

  onRole("follower");
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("pagehide", yieldLock);
  onVis();
  return {
    tabId,
    post: (m) => {
      try {
        ch.postMessage(m);
      } catch {
        /* closed */
      }
    },
    stop() {
      stopped = true;
      yieldLock();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", yieldLock);
      ch.close();
    },
  };
}
