"use client";
import { useRouter } from "next/navigation";
import { ExternalLink, Search } from "lucide-react";
import { create } from "zustand";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { isQmsDataError } from "@qms-pouw/qms-data";
import { PALETTE_PAGES, parseSearch, type SearchResult } from "@/lib/search";
import { blockscout } from "@/lib/live/clients";
import { externalTx } from "@/lib/network";
import { cx } from "../ui/primitives";

export const usePalette = create<{ open: boolean; setOpen(o: boolean): void }>((set) => ({ open: false, setOpen: (open) => set({ open }) }));

type Resolved = SearchResult | { kind: "tx"; hash: string; label: string; href: string } | { kind: "resolving"; label: string } | { kind: "error"; label: string };

/** Command palette (⌘K / Ctrl K). Resolves by pattern; a 66-hex value needs one Blockscout lookup. */
export function SearchPalette() {
  const { open, setOpen } = usePalette();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [hashResult, setHashResult] = useState<Resolved | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const listId = useId();

  useEffect(() => {
    if (open) {
      restore.current = document.activeElement as HTMLElement | null;
      setQ("");
      setSel(0);
      setHashResult(null);
      setTimeout(() => input.current?.focus(), 0);
    } else restore.current?.focus?.();
  }, [open]);

  const parsed = useMemo(() => (q.trim() ? parseSearch(q) : PALETTE_PAGES), [q]);

  // Block hash or transaction hash: one lookup, debounced.
  useEffect(() => {
    const h = parsed[0]?.kind === "hash" ? parsed[0].hash : null;
    if (!h) return setHashResult(null);
    setHashResult({ kind: "resolving", label: "Looking up hash…" });
    const ac = new AbortController();
    const t = setTimeout(() => {
      blockscout
        .block(h, ac.signal)
        .then((b) => setHashResult({ kind: "block", height: b.height, label: `Block ${b.height.toLocaleString("en-US")}`, href: `/block/${b.height}` }))
        .catch((e) => {
          if (ac.signal.aborted) return;
          if (isQmsDataError(e) && (e.kind === "not_found" || (e.kind === "http" && e.extra.status === 422)))
            setHashResult({ kind: "tx", hash: h, label: "Transaction on testnet.qmsscan.io", href: externalTx(h) });
          else setHashResult({ kind: "error", label: "Lookup unavailable · Blockscout not responding" });
        });
    }, 300);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [parsed]);

  const results: Resolved[] = parsed[0]?.kind === "hash" ? (hashResult ? [hashResult] : []) : parsed;
  const actionable = (r: Resolved) => ("href" in r && !("available" in r && r.available === false)) as boolean;

  const go = (r: Resolved | undefined) => {
    if (!r || !actionable(r) || !("href" in r)) return;
    setOpen(false);
    if ("external" in r || r.kind === "tx") window.open(r.href, "_blank", "noopener,noreferrer");
    else router.push(r.href);
  };

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[12vh]" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div role="dialog" aria-modal="true" aria-label="Search" className="w-full max-w-[560px] overflow-hidden rounded-[6px] border border-line-strong bg-surface" style={{ boxShadow: "var(--popover-shadow)" }}>
        <div className="flex items-center gap-2 border-b border-line px-4">
          <Search size={16} strokeWidth={1.5} className="text-muted" aria-hidden />
          <input
            ref={input}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setSel(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setOpen(false);
              else if (e.key === "ArrowDown") {
                e.preventDefault();
                setSel((s) => Math.min(results.length - 1, s + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSel((s) => Math.max(0, s - 1));
              } else if (e.key === "Enter") go(results[sel]);
              else if (e.key === "Tab") e.preventDefault();
            }}
            placeholder="Block height, block or tx hash, address, q123"
            aria-label="Search"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={results.length ? `${listId}-${sel}` : undefined}
            className="h-12 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted"
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="micro rounded-[4px] border border-line px-1.5 py-0.5 text-muted">Esc</kbd>
        </div>
        <ul id={listId} role="listbox" aria-label="Results" className="max-h-[50vh] overflow-auto py-1">
          {results.map((r, i) => {
            const ok = actionable(r);
            const note = "note" in r ? r.note : undefined;
            return (
              <li
                key={`${r.kind}-${r.label}`}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === sel}
                aria-disabled={!ok}
                onMouseEnter={() => setSel(i)}
                onClick={() => go(r)}
                className={cx("flex cursor-pointer items-center gap-2 px-4 py-2 text-[14px]", i === sel && "bg-raised", !ok && "cursor-default text-muted")}
              >
                <span className="flex-1">{r.label}</span>
                {note && <span className="micro text-muted">{note}</span>}
                {(r.kind === "tx" || r.kind === "address") && <ExternalLink size={14} strokeWidth={1.5} aria-label="external" />}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
