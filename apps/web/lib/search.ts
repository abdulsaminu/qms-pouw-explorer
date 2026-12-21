/**
 * Search resolves by pattern only (Phase 3, section 2). A 66-character hex
 * value needs one lookup to tell a block hash from a transaction hash; that
 * lookup is done by the caller (`resolveHash`).
 */
export type SearchResult =
  | { kind: "block"; height: number; label: string; href: string }
  | { kind: "qubo"; height: number; label: string; href: string; available: false; note: string }
  | { kind: "hash"; hash: string; label: string }
  | { kind: "address"; address: string; label: string; href: string; external: true }
  | { kind: "page"; label: string; href: string; available: boolean; note?: string }
  | { kind: "none"; label: string };

const LATER = "Available in a later stage";

export function parseSearch(raw: string): SearchResult[] {
  const q = raw.trim();
  if (!q) return [];
  const qubo = /^(?:qubo\s+|q)(\d{1,9})$/i.exec(q);
  if (qubo) {
    const h = Number(qubo[1]);
    return [
      { kind: "qubo", height: h, label: `QUBO problem for block ${h.toLocaleString("en-US")}`, href: `/qubo/${h}`, available: false, note: LATER },
      { kind: "block", height: h, label: `Block ${h.toLocaleString("en-US")}`, href: `/block/${h}` },
    ];
  }
  const int = q.replace(/,/g, "");
  if (/^\d{1,12}$/.test(int)) {
    const h = Number(int);
    if (!Number.isSafeInteger(h)) return [{ kind: "none", label: "Height out of range" }];
    return [
      { kind: "block", height: h, label: `Block ${h.toLocaleString("en-US")}`, href: `/block/${h}` },
      { kind: "qubo", height: h, label: `QUBO problem for block ${h.toLocaleString("en-US")}`, href: `/qubo/${h}`, available: false, note: LATER },
    ];
  }
  if (/^0x[0-9a-fA-F]{64}$/.test(q)) return [{ kind: "hash", hash: q.toLowerCase(), label: "Look up block or transaction hash" }];
  if (/^0x[0-9a-fA-F]{40}$/.test(q))
    return [{ kind: "address", address: q, label: "Address on testnet.qmsscan.io", href: `https://testnet.qmsscan.io/address/${q}`, external: true }];
  return [{ kind: "none", label: "No match. Try a block height, a block or transaction hash, an address, or “q123”." }];
}

/** Command-palette entries shown with an empty query. */
export const PALETTE_PAGES: SearchResult[] = [
  { kind: "page", label: "Overview", href: "/", available: true },
  { kind: "page", label: "Blocks", href: "/blocks", available: true },
  { kind: "page", label: "Latest block", href: "/block/latest", available: true },
  { kind: "page", label: "Latest finalized block", href: "/block/finalized", available: true },
  { kind: "page", label: "QUBO Explorer", href: "/qubo", available: false, note: LATER },
  { kind: "page", label: "Verify a QUBO file", href: "/qubo/verify", available: false, note: LATER },
  { kind: "page", label: "Mining", href: "/network/mining", available: false, note: LATER },
  { kind: "page", label: "Rewards", href: "/network/rewards", available: false, note: LATER },
  { kind: "page", label: "Finality", href: "/network/finality", available: false, note: LATER },
];
