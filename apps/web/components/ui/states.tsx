"use client";
import { AlertTriangle, Ban, Clock, RotateCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { PENDING_NOTE } from "@/lib/evidence";
import { useNow } from "@/lib/clock";
import { EvidenceChip, cx } from "./primitives";
import { Tip } from "./Tooltip";

/**
 * The five component states (Phase 3): Loading, Pending enrichment, Ready,
 * Unavailable and Mismatch. Ready is simply the content; the others are here.
 */

export function Skeleton({ w = "100%", h = 14, className }: { w?: number | string; h?: number; className?: string | undefined }) {
  return <span aria-hidden className={cx("skeleton", className)} style={{ width: w, height: h }} />;
}

export function LoadingBlock({ lines = 3, label = "Loading" }: { lines?: number; label?: string | undefined }) {
  return (
    <div role="status" aria-label={label} className="space-y-3">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} w={`${90 - i * 15}%`} />
      ))}
    </div>
  );
}

/** Pending enrichment: dashed outline, clock, seconds since the block was produced; "Still pending" after 60 s. */
export function Pending({ sinceMs, onCheck, inline = false }: { sinceMs: number; onCheck?: (() => void) | undefined; inline?: boolean | undefined }) {
  const now = useNow();
  const s = now ? Math.max(0, Math.floor((now - sinceMs) / 1000)) : 0;
  const late = s >= 60;
  return (
    <span className={cx("inline-flex items-center gap-2", !inline && "rounded-[4px] border border-dashed border-pending/70 px-2 py-0.5")}>
      <Tip content={PENDING_NOTE}>
        <span tabIndex={0} className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-pending-fg">
          <Clock size={12} strokeWidth={1.5} aria-hidden />
          {late ? "Still pending" : `Pending · ${s} s`}
          <span className="sr-only">. {PENDING_NOTE}</span>
        </span>
      </Tip>
      {late && onCheck && (
        <button type="button" onClick={onCheck} className="text-[12px] text-accent hover:underline">
          Check again
        </button>
      )}
    </span>
  );
}

/** Unavailable: slash icon, the source that failed, Retry. Never blanks the page. */
export function Unavailable({ reason, onRetry, compact = false }: { reason: string; onRetry?: (() => void) | undefined; compact?: boolean | undefined }) {
  return (
    <div role="status" className={cx("flex flex-wrap items-center gap-2 text-[13px] text-muted", !compact && "rounded-[4px] border border-line bg-raised/40 px-3 py-2.5")}>
      <Ban size={14} strokeWidth={1.5} aria-hidden className="text-unavailable" />
      <span>Unavailable · {reason}</span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="ml-auto inline-flex items-center gap-1 text-accent hover:underline">
          <RotateCw size={12} strokeWidth={1.5} aria-hidden /> Retry
        </button>
      )}
    </div>
  );
}

export interface MismatchItem {
  label: string;
  ours: string;
  theirs: string;
  oursSource: string;
  theirsSource: string;
}

/** Mismatch: a hard check failed. Both values side by side; data is still shown elsewhere. */
export function Mismatch({ title, items }: { title: string; items: MismatchItem[] }) {
  const [open, setOpen] = useState(false);
  const report = items.map((i) => `${i.label}\n  ${i.oursSource}: ${i.ours}\n  ${i.theirsSource}: ${i.theirs}`).join("\n");
  return (
    <div role="alert" className="rounded-[4px] border border-line border-l-4 border-l-mismatch bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <AlertTriangle size={16} strokeWidth={1.5} className="text-mismatch" aria-hidden />
        <span className="font-medium">{title}</span>
        <div className="ml-auto flex gap-3 text-[13px]">
          <button type="button" className="text-accent hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>
            Details
          </button>
          <button type="button" className="text-accent hover:underline" onClick={() => void navigator.clipboard?.writeText(`${title}\n${report}`).catch(() => {})}>
            Copy report
          </button>
        </div>
      </div>
      {items.slice(0, open ? items.length : 1).map((i) => (
        <div key={i.label} className="mt-3 grid gap-2 text-[13px] sm:grid-cols-2">
          <div>
            <div className="label">{i.oursSource}</div>
            <div className="num break-all">{i.ours}</div>
          </div>
          <div>
            <div className="label">{i.theirsSource}</div>
            <div className="num break-all">{i.theirs}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** A diagnostic deviation: quiet text-muted note with the ◇ Observed chip. Not a Mismatch. */
export function DiagnosticNote({ children }: { children: ReactNode }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
      <EvidenceChip kind="observed" />
      <span>{children}</span>
    </p>
  );
}
