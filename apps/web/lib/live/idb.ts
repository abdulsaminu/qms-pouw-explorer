"use client";
import type { RawBsBlock } from "@qms-pouw/qms-data";

/**
 * Finalized blocks persist to IndexedDB, keyed "genesisHash:height" (Phase 2).
 * A different genesis hash never matches an old key, so a network reset can
 * never surface stale blocks. Every call fails soft: storage is a convenience.
 */
const DB = "qms-pouw-explorer";
const STORE = "finalized-blocks";
const pad = (h: number) => String(h).padStart(12, "0");
const key = (genesis: string, h: number) => `${genesis.toLowerCase()}:${pad(h)}`;

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveFinalized(genesis: string, blocks: RawBsBlock[]): Promise<void> {
  if (!blocks.length) return;
  const db = await open();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readwrite");
    const st = tx.objectStore(STORE);
    for (const b of blocks) st.put(b, key(genesis, b.height));
    await new Promise<void>((res) => {
      tx.oncomplete = tx.onerror = tx.onabort = () => res();
    });
  } catch {
    /* quota or private mode: ignore */
  } finally {
    db.close();
  }
}

/** The newest `limit` finalized blocks stored for this genesis. */
export async function loadFinalized(genesis: string, limit: number): Promise<RawBsBlock[]> {
  const db = await open();
  if (!db) return [];
  try {
    const range = IDBKeyRange.bound(`${genesis.toLowerCase()}:`, `${genesis.toLowerCase()}:\uffff`);
    const out: RawBsBlock[] = [];
    await new Promise<void>((res) => {
      const req = db.transaction(STORE, "readonly").objectStore(STORE).openCursor(range, "prev");
      req.onsuccess = () => {
        const c = req.result;
        if (!c || out.length >= limit) return res();
        out.push(c.value as RawBsBlock);
        c.continue();
      };
      req.onerror = () => res();
    });
    return out;
  } catch {
    return [];
  } finally {
    db.close();
  }
}
