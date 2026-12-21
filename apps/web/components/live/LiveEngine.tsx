"use client";
import { useQueryClient } from "@tanstack/react-query";
import { connectBlockSocket, genesisKey, isEnriched } from "@qms-pouw/qms-data";
import { useEffect, useRef } from "react";
import { useFinalized, useGenesisCheck, useHead, useStats } from "@/hooks/useNetwork";
import { blockscout, tracked } from "@/lib/live/clients";
import { loadFinalized, saveFinalized } from "@/lib/live/idb";
import { useLive } from "@/lib/live/store";
import { CADENCE, NETWORK } from "@/lib/network";

const visible = () => typeof document === "undefined" || document.visibilityState === "visible";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Keeps the recent window in step with the chain (Phase 2 data architecture):
 *  - head: Blockscout socket push, polling fallback every 5 s;
 *  - newest Blockscout page (50 blocks) refetched on each new head and at
 *    +10 / +20 / +40 / +60 s while any block in it is still pending enrichment;
 *  - backfill to 500 blocks: 9 more pages, one every 3 s (~30 s);
 *  - finalized blocks written to IndexedDB under the genesis key;
 *  - nothing is fetched while the tab is hidden.
 * Mounted once, in the root layout. Renders nothing.
 */
export function LiveEngine() {
  const qc = useQueryClient();
  const genesisQ = useGenesisCheck();
  const head = useHead().data;
  const finalized = useFinalized().data;
  useStats();
  const genesis = useLive((s) => s.genesis);
  const gKey = genesisKey(NETWORK);

  const page1InFlight = useRef<Promise<void> | null>(null);
  const lastHeadFetched = useRef<number | null>(null);
  const lastFinalized = useRef<number | null>(null);
  const finalizedRef = useRef<number | null>(null);
  const saved = useRef(new Set<number>());
  finalizedRef.current = finalized ?? null;

  async function refreshNewest(): Promise<void> {
    if (!visible()) return;
    if (page1InFlight.current) return page1InFlight.current;
    const p = (async () => {
      try {
        const page = await tracked("blockscout", () => blockscout.blocks());
        useLive.getState().mergeBlocks(page.items, finalizedRef.current);
      } catch {
        /* health already recorded; components show Unavailable */
      } finally {
        page1InFlight.current = null;
      }
    })();
    page1InFlight.current = p;
    return p;
  }

  // Restore finalized blocks for this genesis, unless the network was reset.
  useEffect(() => {
    if (genesis !== "ok") return;
    let cancelled = false;
    void loadFinalized(gKey, CADENCE.windowSize).then((items) => {
      if (!cancelled) useLive.getState().mergeBlocks(items, null, { fromCache: true });
    });
    return () => {
      cancelled = true;
    };
  }, [genesis, gKey]);

  // Push socket where configured.
  useEffect(() => {
    if (!NETWORK.blockscoutSocketUrl || typeof WebSocket === "undefined") {
      useLive.setState({ socket: "disabled" });
      return;
    }
    const sock = connectBlockSocket(NETWORK, {
      onNewBlock: (b) => {
        const cur = qc.getQueryData<number>(["rpc", "head"]);
        if (cur == null || b.height > cur) qc.setQueryData(["rpc", "head"], b.height);
      },
      onStatus: (s) => useLive.setState({ socket: s }),
    });
    return () => sock.close();
  }, [qc]);

  // New head → newest page.
  useEffect(() => {
    if (head == null || genesis === "reset") return;
    if (lastHeadFetched.current != null && head <= lastHeadFetched.current) return;
    lastHeadFetched.current = head;
    void refreshNewest();
    // refreshNewest is stable in behaviour; deliberately keyed on head only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [head, genesis]);

  // Backfill the 500-block window once the first page is in.
  useEffect(() => {
    if (genesis === "reset") return;
    let stopped = false;
    void (async () => {
      while (!stopped && Object.keys(useLive.getState().blocks).length === 0) await sleep(250);
      let cursor: number | null = Math.min(...Object.keys(useLive.getState().blocks).map(Number));
      const pages = CADENCE.windowSize / CADENCE.pageSize;
      let failures = 0;
      for (let i = 1; i < pages && cursor != null && !stopped; i++) {
        await sleep(CADENCE.backfillSpacing);
        while (!stopped && !visible()) await sleep(1000);
        // Skip pages already restored from IndexedDB.
        const have = useLive.getState().blocks;
        const needed = Array.from({ length: CADENCE.pageSize }, (_, k) => cursor! - 1 - k).some((h) => h > 0 && !have[h]);
        if (!needed) {
          cursor -= CADENCE.pageSize;
          useLive.getState().setBackfill(i + 1, false);
          continue;
        }
        try {
          const page = await tracked("blockscout", () => blockscout.blocks({ cursor: cursor! }));
          useLive.getState().mergeBlocks(page.items, finalizedRef.current);
          cursor = page.next;
          useLive.getState().setBackfill(i + 1, false);
        } catch {
          // Retry this page up to three times, 10 s apart; then leave the window short.
          if (++failures > 3) break;
          await sleep(10_000);
          i--;
        }
      }
      if (!stopped) useLive.getState().setBackfill(pages, true);
    })();
    return () => {
      stopped = true;
    };
  }, [genesis]);

  // Enrichment schedule: refetch the newest page at +10/+20/+40/+60 s after a pending block first appeared.
  const version = useLive((s) => s.version);
  useEffect(() => {
    const now = Date.now();
    let due = Infinity;
    for (const e of Object.values(useLive.getState().blocks)) {
      if (isEnriched(e.raw) || e.fromCache) continue;
      for (const off of CADENCE.enrichment) {
        const t = e.firstSeenMs + off;
        if (t > now) {
          due = Math.min(due, t);
          break;
        }
      }
    }
    if (!Number.isFinite(due)) return;
    const timer = setTimeout(() => void refreshNewest(), Math.max(250, due - now));
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  // Finality transitions: measure lag, persist finalized + enriched blocks.
  useEffect(() => {
    if (finalized == null) return;
    const prev = lastFinalized.current;
    lastFinalized.current = finalized;
    if (prev != null) useLive.getState().recordFinalized(prev, finalized);
    if (genesis !== "ok") return;
    const toSave = Object.values(useLive.getState().blocks)
      .filter((e) => e.raw.height <= finalized && isEnriched(e.raw) && !e.fromCache && !saved.current.has(e.raw.height))
      .map((e) => e.raw);
    for (const b of toSave) saved.current.add(b.height);
    void saveFinalized(gKey, toSave);
  }, [finalized, genesis, gKey, version]);

  // "Check again" from a Still-pending block.
  const nonce = useLive((s) => s.refreshNonce);
  useEffect(() => {
    if (nonce) void refreshNewest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce]);

  // Hidden-tab handling: on return after > 60 s, refresh and show "Updated just now".
  useEffect(() => {
    let hiddenAt: number | null = null;
    const onVis = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      else {
        const away = hiddenAt != null ? Date.now() - hiddenAt : 0;
        hiddenAt = null;
        void qc.invalidateQueries({ queryKey: ["rpc"] });
        void refreshNewest().then(() => {
          if (away > 60_000) useLive.getState().setResumed(Date.now());
        });
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qc]);

  void genesisQ;
  return null;
}
