"use client";
import { useEffect, useRef, useState } from "react";
import type { ListBlock } from "@/lib/live/store";
import { formatInteger, formatPercent, shortHash } from "@/lib/format";
import { useNow } from "@/lib/clock";
import { Amount, FinalityBadge, Height, LifecycleSteps, RelativeTime, cx } from "../ui/primitives";
import { Pending } from "../ui/states";
import { Clock } from "lucide-react";
import { Tip } from "../ui/Tooltip";

/**
 * Holds the displayed rows still while the pointer (or focus) is over the
 * list; new rows queue behind an "N new blocks" pill (Phase 3, live data).
 */
export function useFrozenRows(rows: ListBlock[]) {
  const [frozen, setFrozen] = useState(false);
  const [shown, setShown] = useState(rows);
  useEffect(() => {
    if (!frozen) setShown(rows);
    else
      setShown((cur) => {
        // Keep the same heights, but refresh their contents (enrichment, finality).
        const byH = new Map(rows.map((r) => [r.height, r]));
        return cur.map((r) => byH.get(r.height) ?? r);
      });
  }, [rows, frozen]);
  const top = shown[0]?.height ?? 0;
  const queued = frozen ? rows.filter((r) => r.height > top).length : 0;
  return { shown, queued, hold: () => setFrozen(true), release: () => setFrozen(false) };
}

/** Heights that appeared since the previous render get the slide-in class once. */
export function useEntering(rows: ListBlock[]) {
  const seen = useRef<Set<number> | null>(null);
  const entering = new Set<number>();
  if (seen.current) for (const r of rows) if (!seen.current.has(r.height)) entering.add(r.height);
  useEffect(() => {
    seen.current = new Set(rows.map((r) => r.height));
  }, [rows]);
  return entering;
}

export function NewBlocksPill({ n, onClick }: { n: number; onClick: () => void }) {
  if (!n) return null;
  return (
    <button type="button" onClick={onClick} className="absolute left-1/2 top-2 z-10 -translate-x-1/2 rounded-full border border-line-strong bg-raised px-3 py-1 text-[12px] text-text" style={{ boxShadow: "var(--popover-shadow)" }}>
      {n} new block{n === 1 ? "" : "s"}
    </button>
  );
}

export function ReplacedTag({ b }: { b: ListBlock }) {
  const now = useNow();
  if (!b.replacedAtMs || !now || now - b.replacedAtMs > 120_000) return null;
  return (
    <Tip content={`Blockscout now reports a different block at this height. Previous hash ${shortHash(b.replacedHash ?? "")}.`}>
      <span tabIndex={0} className="micro rounded-[4px] border border-pending/60 px-1 text-pending-fg">
        Replaced
      </span>
    </Tip>
  );
}

export function DifficultyCell({ b, onCheck }: { b: ListBlock; onCheck?: (() => void) | undefined }) {
  if (b.difficulty != null) return <span className="num">{formatInteger(b.difficulty)}</span>;
  return <Pending sinceMs={b.timestamp * 1000} onCheck={onCheck} inline />;
}

export function GasCell({ b }: { b: ListBlock }) {
  const pct = b.gasLimit > 0n ? Number((b.gasUsed * 10000n) / b.gasLimit) / 100 : 0;
  return <span className="num">{formatPercent(pct)}</span>;
}

/** Live stream row (Overview): height, age, miner, txs, difficulty, lifecycle, QUBO glyph. */
/** Live finding 5: a height Blockscout has not listed yet while it lists later ones. */
export function IndexingNote() {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-muted">
      <Clock size={12} strokeWidth={1.5} aria-hidden />
      Waiting for Blockscout
    </span>
  );
}

export function StreamRow({ b, entering, onCheck }: { b: ListBlock; entering: boolean; onCheck: () => void }) {
  if (b.indexing)
    return (
      <tr className={cx("h-10 border-b border-line last:border-b-0", entering && "row-enter")} data-indexing="true">
        <td className="px-3">
          <Height h={b.height} glyph />
        </td>
        <td className="px-3" colSpan={5}>
          <IndexingNote />
        </td>
      </tr>
    );
  return (
    <tr className={cx("h-10 border-b border-line last:border-b-0 hover:bg-raised", entering && "row-enter")}>
      <td className="px-3">
        <span className="inline-flex items-center gap-2">
          <Height h={b.height} glyph />
          <ReplacedTag b={b} />
        </span>
      </td>
      <td className="px-3 text-muted">
        <RelativeTime unix={b.timestamp} />
      </td>
      <td className="hidden px-3 md:table-cell">
        <span className="num whitespace-nowrap text-muted" title={b.miner}>
          {shortHash(b.miner)}
        </span>
      </td>
      <td className="hidden px-3 text-right md:table-cell">
        <span className="num">{b.txCount}</span>
      </td>
      <td className="px-3 text-right">
        <DifficultyCell b={b} onCheck={onCheck} />
      </td>
      <td className="hidden px-3 sm:table-cell">
        <LifecycleSteps enriched={b.enriched} finalized={b.finalized} compact />
      </td>
    </tr>
  );
}

export function RewardCell({ b }: { b: ListBlock }) {
  if (!b.rewards) return <span className="text-muted">—</span>;
  return <Amount atto={b.rewards.grossAllocation} unit={false} />;
}

export { FinalityBadge };
