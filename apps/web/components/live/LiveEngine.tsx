"use client";
import { useQueryClient } from "@tanstack/react-query";
import { connectBlockSocket, genesisKey, isEnriched, type RawBsBlock, type RawBsStats } from "@qms-pouw/qms-data";
import { useEffect, useRef } from "react";
import { useFinalized, useGenesisCheck, useHead, useStats } from "@/hooks/useNetwork";
import { blockscout, tracked } from "@/lib/live/clients";
import { startCoordinator, type Coordinator, type Message, type Snapshot } from "@/lib/live/coordinator";
import type { FinalizedReading } from "@/lib/depth";
import { loadFinalized, saveFinalized } from "@/lib/live/idb";
import { useLive, windowHoles } from "@/lib/live/store";

const HOLE_RECHECKS = [3_000, 10_000, 20_000];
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
 *
 * Multi-tab (D5): only the leading visible tab does any of the above. Other
 * tabs follow over BroadcastChannel (see lib/live/coordinator.ts).
 * Mounted once, in the root layout. Renders nothing.
 */
export function LiveEngine() {
  const qc = useQueryClient();
  const genesisQ = useGenesisCheck();
  const headQ = useHead();
  const finQ = useFinalized();
  const statsQ = useStats();
  const head = headQ.data;
  const finalized = finQ.data;
  const genesis = useLive((s) => s.genesis);
  const role = useLive((s) => s.role);
  const active = role !== "follower";
  const gKey = genesisKey(NETWORK);

  const coord = useRef<Coordinator | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const page1InFlight = useRef<Promise<void> | null>(null);
  const lastHeadFetched = useRef<number | null>(null);
  const lastFinalized = useRef<number | null>(null);
  const finalizedRef = useRef<number | null>(null);
  const saved = useRef(new Set<number>());
  finalizedRef.current = finalized ?? null;

  const post = (m: Message) => {
    if (activeRef.current) coord.current?.post(m);
  };
  const merge = (items: RawBsBlock[]) => {
    useLive.getState().mergeBlocks(items, finalizedRef.current);
    post({ type: "blocks", items, finalized: finalizedRef.current });
  };

  async function refreshNewest(): Promise<void> {
    if (!visible() || !activeRef.current) return;
    if (page1InFlight.current) return page1InFlight.current;
    const p = (async () => {
      try {
        const page = await tracked("blockscout", () => blockscout.blocks());
        merge(page.items);
      } catch {
        /* health already recorded; components show Unavailable */
      } finally {
        page1InFlight.current = null;
      }
    })();
    page1InFlight.current = p;
    return p;
  }

  // ---------------------------------------------------------- coordination
  useEffect(() => {
    const snapshot = (): Snapshot => {
      const s = useLive.getState();
      const hs = qc.getQueryState<number>(["rpc", "head"]);
      const fs = qc.getQueryState<FinalizedReading>(["rpc", "finalized"]);
      const ss = qc.getQueryState<RawBsStats>(["blockscout", "stats"]);
      return {
        head: hs?.data ?? null,
        headAt: hs?.dataUpdatedAt ?? 0,
        finalized: fs?.data?.finalized ?? null,
        finalizedHead: fs?.data?.head ?? null,
        finalizedAt: fs?.dataUpdatedAt ?? 0,
        stats: ss?.data ?? null,
        statsAt: ss?.dataUpdatedAt ?? 0,
        blocks: Object.values(s.blocks).map((e) => e.raw),
        lags: s.lags,
        health: s.health,
        genesis: s.genesis,
        genesisDetail: s.genesisDetail,
        backfillDone: s.backfillDone,
      };
    };
    const apply = (m: Message, from: Coordinator) => {
      const st = useLive.getState();
      const leading = st.role !== "follower";
      switch (m.type) {
        case "hello":
          if (leading) from.post({ type: "snapshot", to: m.from, snap: snapshot() });
          return;
        case "refresh":
          if (leading) void refreshNewest();
          return;
      }
      if (leading) return; // a leader never takes data from another tab
      switch (m.type) {
        case "snapshot": {
          if (m.to !== from.tabId) return;
          const s = m.snap;
          if (s.head != null) qc.setQueryData(["rpc", "head"], s.head, { updatedAt: s.headAt });
          if (s.finalized != null) qc.setQueryData<FinalizedReading>(["rpc", "finalized"], { finalized: s.finalized, head: s.finalizedHead ?? null }, { updatedAt: s.finalizedAt });
          if (s.stats) qc.setQueryData(["blockscout", "stats"], s.stats, { updatedAt: s.statsAt });
          st.mergeBlocks(s.blocks, s.finalized);
          useLive.setState({ lags: s.lags, health: s.health, backfillDone: s.backfillDone });
          st.setGenesis(s.genesis, s.genesisDetail);
          return;
        }
        case "head":
          qc.setQueryData(["rpc", "head"], m.v, { updatedAt: m.at });
          return;
        case "finalized":
          qc.setQueryData<FinalizedReading>(["rpc", "finalized"], { finalized: m.v, head: m.head ?? null }, { updatedAt: m.at });
          return;
        case "stats":
          qc.setQueryData(["blockscout", "stats"], m.v, { updatedAt: m.at });
          return;
        case "blocks":
          st.mergeBlocks(m.items, m.finalized);
          return;
        case "lags":
          useLive.setState({ lags: m.v });
          return;
        case "health":
          useLive.setState({ health: m.v });
          return;
        case "genesis":
          st.setGenesis(m.v, m.detail);
          return;
        case "backfill":
          useLive.setState({ backfillDone: m.done });
          return;
      }
    };
    const c = startCoordinator(
      gKey,
      (r) => {
        const was = useLive.getState().role;
        useLive.setState({ role: r });
        // The first call happens inside startCoordinator, before `c` exists: defer.
        if (r === "follower" && visible()) queueMicrotask(() => c.post({ type: "hello", from: c.tabId }));
        if (r !== "follower" && was === "follower") {
          // Took over: refresh at once; backfill and timers resume via effects.
          lastHeadFetched.current = null;
          void qc.invalidateQueries({ queryKey: ["rpc"] });
        }
      },
      (m) => apply(m, c),
    );
    coord.current = c;
    const onVis = () => {
      if (visible() && useLive.getState().role === "follower") c.post({ type: "hello", from: c.tabId });
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      c.stop();
      coord.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qc, gKey]);

  // Expose the role for tests and diagnostics (html[data-poll-role]).
  useEffect(() => {
    document.documentElement.dataset.pollRole = role;
  }, [role]);

  // Leader → followers: network figures as they change.
  useEffect(() => {
    if (head != null) post({ type: "head", v: head, at: headQ.dataUpdatedAt });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [head, active]);
  useEffect(() => {
    if (finalized == null) return;
    const head = qc.getQueryData<FinalizedReading>(["rpc", "finalized"])?.head ?? null;
    post({ type: "finalized", v: finalized, head, at: finQ.dataUpdatedAt });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finQ.dataUpdatedAt, active]);
  useEffect(() => {
    if (statsQ.data) post({ type: "stats", v: statsQ.data, at: statsQ.dataUpdatedAt });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statsQ.dataUpdatedAt, active]);
  useEffect(() => {
    post({ type: "genesis", v: genesis, detail: useLive.getState().genesisDetail });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [genesis, active]);
  useEffect(
    () =>
      useLive.subscribe((s, prev) => {
        if (s.health !== prev.health && s.role !== "follower") coord.current?.post({ type: "health", v: s.health });
      }),
    [],
  );

  // ---------------------------------------------------------- data work (leader / solo only)

  // Restore finalized blocks for this genesis, unless the network was reset (local read; all tabs).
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
    if (!active) return;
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
    return () => {
      sock.close();
      useLive.setState({ socket: "closed" });
    };
  }, [qc, active]);

  // New head → newest page.
  useEffect(() => {
    if (!active || head == null || genesis === "reset") return;
    if (lastHeadFetched.current != null && head <= lastHeadFetched.current) return;
    lastHeadFetched.current = head;
    void refreshNewest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [head, genesis, active]);

  // Backfill the 500-block window once the first page is in.
  useEffect(() => {
    if (!active || genesis === "reset") return;
    let stopped = false;
    void (async () => {
      while (!stopped && Object.keys(useLive.getState().blocks).length === 0) await sleep(250);
      if (stopped) return;
      let cursor: number | null = Math.min(...Object.keys(useLive.getState().blocks).map(Number));
      const top = Math.max(...Object.keys(useLive.getState().blocks).map(Number));
      const floor = top - CADENCE.windowSize + 1;
      const pages = CADENCE.windowSize / CADENCE.pageSize;
      let failures = 0;
      // Fill any gap between the newest page and the window floor, then below.
      cursor = top - CADENCE.pageSize + 1;
      for (let i = 1; i < pages && cursor != null && cursor > Math.max(1, floor) && !stopped; i++) {
        await sleep(CADENCE.backfillSpacing);
        while (!stopped && !visible()) await sleep(1000);
        if (stopped || !activeRef.current) return;
        // Skip pages already present (IndexedDB, or shared by a previous leader).
        const have = useLive.getState().blocks;
        const c: number = cursor;
        const needed = Array.from({ length: CADENCE.pageSize }, (_, k) => c - 1 - k).some((h) => h > 0 && h >= floor && !have[h]);
        if (!needed) {
          cursor = c - CADENCE.pageSize;
          useLive.getState().setBackfill(i + 1, false);
          continue;
        }
        try {
          const page = await tracked("blockscout", () => blockscout.blocks({ cursor: c }));
          merge(page.items);
          cursor = page.next;
          useLive.getState().setBackfill(i + 1, false);
        } catch {
          // Retry this page up to three times, 10 s apart; then leave the window short.
          if (++failures > 3) break;
          await sleep(10_000);
          i--;
        }
      }
      if (!stopped && activeRef.current) {
        useLive.getState().setBackfill(pages, true);
        post({ type: "backfill", done: true });
      }
    })();
    return () => {
      stopped = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [genesis, active]);

  // Enrichment schedule: refetch the newest page at +10/+20/+40/+60 s after a pending block first appeared.
  const version = useLive((s) => s.version);
  useEffect(() => {
    if (!active) return;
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
  }, [version, active]);

  // Holes (live finding 5): Blockscout listed a later block first. Re-read just that height at
  // +3 / +10 / +20 s instead of waiting for the next newest-page refresh. Bounded; leader only.
  const holeTimers = useRef(new Map<number, ReturnType<typeof setTimeout>[]>());
  useEffect(() => {
    if (!active) return;
    const heights = Object.keys(useLive.getState().blocks).map(Number);
    const holes = windowHoles(heights);
    for (const [h, timers] of holeTimers.current)
      if (!holes.includes(h)) {
        timers.forEach(clearTimeout);
        holeTimers.current.delete(h);
      }
    for (const h of holes.slice(0, 5)) {
      if (holeTimers.current.has(h)) continue;
      const timers = HOLE_RECHECKS.map((ms) =>
        setTimeout(async () => {
          if (!activeRef.current || !visible() || useLive.getState().blocks[h]) return;
          try {
            merge([await tracked("blockscout", () => blockscout.block(h))]);
          } catch {
            /* still not indexed: the next re-check or the newest-page refresh will find it */
          }
        }, ms),
      );
      holeTimers.current.set(h, timers);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, active]);
  useEffect(
    () => () => {
      for (const t of holeTimers.current.values()) t.forEach(clearTimeout);
      holeTimers.current.clear();
    },
    [],
  );

  // Finality transitions: measure lag, persist finalized + enriched blocks.
  useEffect(() => {
    if (finalized == null) return;
    const prev = lastFinalized.current;
    lastFinalized.current = finalized;
    if (!active) return;
    if (prev != null && useLive.getState().recordFinalized(prev, finalized).length) post({ type: "lags", v: useLive.getState().lags });
    if (genesis !== "ok") return;
    const toSave = Object.values(useLive.getState().blocks)
      .filter((e) => e.raw.height <= finalized && isEnriched(e.raw) && !e.fromCache && !saved.current.has(e.raw.height))
      .map((e) => e.raw);
    for (const b of toSave) saved.current.add(b.height);
    void saveFinalized(gKey, toSave);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finalized, genesis, gKey, version, active]);

  // "Check again" from a Still-pending block (a follower asks the leader).
  const nonce = useLive((s) => s.refreshNonce);
  useEffect(() => {
    if (!nonce) return;
    if (activeRef.current) void refreshNewest();
    else coord.current?.post({ type: "refresh" });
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
        if (activeRef.current) void qc.invalidateQueries({ queryKey: ["rpc"] });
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
