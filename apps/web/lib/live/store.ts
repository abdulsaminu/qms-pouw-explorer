"use client";
import { create } from "zustand";
import { isEnriched, miningInfo, rewardAllocation, type DataSource, type RawBsBlock, type RewardAllocation } from "@qms-pouw/qms-data";
import { CADENCE } from "../network";

export type SourceKey = "rpc" | "blockscout" | "qubo";
export interface SourceHealth {
  status: "unknown" | "ok" | "down";
  lastOkMs: number | null;
  lastError: string | null;
  lastErrorMs: number | null;
}

/** One block of the recent window, as Blockscout reported it plus what this tab observed. */
export interface WindowEntry {
  raw: RawBsBlock;
  /** When this tab first saw the block (ms). Drives the enrichment schedule and the Pending timer. */
  firstSeenMs: number;
  /** Seen while still above the RPC finalized height (so its finality lag can be measured). */
  seenUnfinalized: boolean;
  /** Hash previously held at this height, if Blockscout later reported a different one. */
  replacedHash: string | null;
  replacedAtMs: number | null;
  /** Restored from IndexedDB rather than fetched in this session. */
  fromCache: boolean;
}

export interface FinalityLagSample {
  height: number;
  /** Observed finalization time minus block timestamp, ms. Resolution ±10 s (finalized poll). */
  lagMs: number;
}

export type GenesisState = "checking" | "ok" | "reset" | "unknown";

interface LiveState {
  genesis: GenesisState;
  genesisDetail: string | null;
  blocks: Record<number, WindowEntry>;
  version: number;
  backfilledPages: number;
  backfillDone: boolean;
  lags: FinalityLagSample[];
  health: Record<SourceKey, SourceHealth>;
  lastSyncMs: number | null;
  /** Set when the tab returns after more than 60 s hidden; cleared by the toast. */
  resumedAtMs: number | null;
  /** Blockscout push socket; "disabled" when no socket URL is configured (stand-in). */
  socket: "disabled" | "connecting" | "open" | "closed";
  /** Multi-tab role: only "leader" and "solo" tabs touch the network for polling and backfill. */
  role: "solo" | "leader" | "follower";
  /** Incremented by "Check again"; the engine refetches the newest page. */
  refreshNonce: number;
  requestRefresh(): void;
  setGenesis(g: GenesisState, detail?: string | null): void;
  mergeBlocks(items: RawBsBlock[], finalized: number | null, opts?: { fromCache?: boolean }): void;
  recordFinalized(prev: number, next: number): FinalityLagSample[];
  setBackfill(pages: number, done: boolean): void;
  ok(source: SourceKey): void;
  fail(source: SourceKey, message: string): void;
  setResumed(ms: number | null): void;
}

const blankHealth = (): SourceHealth => ({ status: "unknown", lastOkMs: null, lastError: null, lastErrorMs: null });
export const sourceKey = (s: DataSource): SourceKey => (s === "blockscout-socket" ? "blockscout" : s);

export const useLive = create<LiveState>((set, get) => ({
  genesis: "checking",
  genesisDetail: null,
  blocks: {},
  version: 0,
  backfilledPages: 0,
  backfillDone: false,
  lags: [],
  health: { rpc: blankHealth(), blockscout: blankHealth(), qubo: blankHealth() },
  lastSyncMs: null,
  resumedAtMs: null,
  socket: "disabled",
  role: "follower",
  refreshNonce: 0,
  requestRefresh: () => set({ refreshNonce: get().refreshNonce + 1 }),

  setGenesis: (genesis, genesisDetail = null) => set({ genesis, genesisDetail }),

  mergeBlocks(items, finalized, opts = {}) {
    if (items.length === 0) return;
    const now = Date.now();
    const blocks = { ...get().blocks };
    for (const raw of items) {
      const prev = blocks[raw.height];
      if (prev && opts.fromCache) continue; // fresh data always wins over the cache
      const replaced = prev && prev.raw.hash.toLowerCase() !== raw.hash.toLowerCase();
      blocks[raw.height] = {
        raw,
        firstSeenMs: prev?.firstSeenMs ?? now,
        seenUnfinalized: prev?.seenUnfinalized ?? (!opts.fromCache && (finalized == null || raw.height > finalized)),
        replacedHash: replaced ? prev.raw.hash : (prev?.replacedHash ?? null),
        replacedAtMs: replaced ? now : (prev?.replacedAtMs ?? null),
        fromCache: !!opts.fromCache && !prev,
      };
    }
    // Keep the newest CADENCE.windowSize heights (plus a little slack for the stream).
    const heights = Object.keys(blocks).map(Number).sort((a, b) => b - a);
    for (const h of heights.slice(CADENCE.windowSize + 20)) delete blocks[h];
    set({ blocks, version: get().version + 1, lastSyncMs: opts.fromCache ? get().lastSyncMs : now });
  },

  recordFinalized(prev, next) {
    if (next <= prev) return [];
    const now = Date.now();
    const samples: FinalityLagSample[] = [];
    for (let h = prev + 1; h <= next; h++) {
      const b = get().blocks[h];
      if (!b || !b.seenUnfinalized) continue;
      const ts = Date.parse(b.raw.timestamp);
      if (Number.isFinite(ts)) samples.push({ height: h, lagMs: Math.max(0, now - ts) });
    }
    if (samples.length) set({ lags: [...get().lags, ...samples].slice(-CADENCE.windowSize) });
    return samples;
  },

  setBackfill: (backfilledPages, backfillDone) => set({ backfilledPages, backfillDone }),

  ok(source) {
    const h = get().health;
    set({ health: { ...h, [source]: { ...h[source], status: "ok", lastOkMs: Date.now() } } });
  },
  fail(source, message) {
    const h = get().health;
    set({ health: { ...h, [source]: { ...h[source], status: "down", lastError: message, lastErrorMs: Date.now() } } });
  },
  setResumed: (resumedAtMs) => set({ resumedAtMs }),
}));

// ------------------------------------------------------------ derived view

export type Lifecycle = "produced" | "enriched" | "finalized";

/** A window block prepared for display. All amounts stay bigint. */
export interface ListBlock {
  height: number;
  /**
   * A height inside the window that Blockscout has not listed yet while it
   * lists later ones (out-of-order indexing, live finding 5). Only height and
   * finality are known; the row says "Waiting for Blockscout".
   */
  indexing?: true;
  hash: string;
  timestamp: number;
  miner: string;
  txCount: number;
  gasUsed: bigint;
  gasLimit: bigint;
  difficulty: bigint | null;
  nonceValue: bigint | null;
  rewards: RewardAllocation | null;
  enriched: boolean;
  finalized: boolean;
  /** Finality is unknown until the RPC finalized height has been read. */
  finalityKnown: boolean;
  lifecycle: Lifecycle;
  firstSeenMs: number;
  replacedHash: string | null;
  replacedAtMs: number | null;
  raw: RawBsBlock;
}

export function toListBlock(e: WindowEntry, finalized: number | null): ListBlock {
  const r = e.raw;
  const enriched = isEnriched(r);
  const mining = miningInfo(r);
  const fin = finalized != null && r.height <= finalized;
  return {
    height: r.height,
    hash: r.hash.toLowerCase(),
    timestamp: Math.floor(Date.parse(r.timestamp) / 1000),
    miner: r.miner.hash.toLowerCase(),
    txCount: r.transactions_count,
    gasUsed: BigInt(r.gas_used),
    gasLimit: BigInt(r.gas_limit),
    difficulty: mining?.difficulty ?? null,
    nonceValue: mining?.nonceValue ?? null,
    rewards: rewardAllocation(r),
    enriched,
    finalized: fin,
    finalityKnown: finalized != null,
    lifecycle: fin ? "finalized" : enriched ? "enriched" : "produced",
    firstSeenMs: e.firstSeenMs,
    replacedHash: e.replacedHash,
    replacedAtMs: e.replacedAtMs,
    raw: r,
  };
}

/** Newest heights in which a missing block is treated as "not indexed yet" rather than a backfill gap. */
export const HOLE_DEPTH = 60;

/** Heights missing between listed blocks near the top of the window, newest first. */
export function windowHoles(heights: readonly number[]): number[] {
  if (!heights.length) return [];
  const have = new Set(heights);
  const top = Math.max(...heights);
  const out: number[] = [];
  for (let h = top - 1; h > top - HOLE_DEPTH && h > 0; h--) if (!have.has(h)) out.push(h);
  // Only holes with a listed block below them: below the lowest listed height is backfill, not a hole.
  const low = Math.min(...heights);
  return out.filter((h) => h > low);
}

export function placeholderBlock(height: number, finalized: number | null, firstSeenMs: number): ListBlock {
  const fin = finalized != null && height <= finalized;
  return {
    height,
    indexing: true,
    hash: "",
    timestamp: 0,
    miner: "",
    txCount: 0,
    gasUsed: 0n,
    gasLimit: 0n,
    difficulty: null,
    nonceValue: null,
    rewards: null,
    enriched: false,
    finalized: fin,
    finalityKnown: finalized != null,
    lifecycle: fin ? "finalized" : "produced",
    firstSeenMs,
    replacedHash: null,
    replacedAtMs: null,
    raw: null as unknown as RawBsBlock,
  };
}
