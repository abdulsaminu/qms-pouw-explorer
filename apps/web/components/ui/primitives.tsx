"use client";
import Link from "next/link";
import { Check, Copy, ExternalLink } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { amountTitle, formatAmount, formatHeight, formatObjectiveFull, formatObjectiveShort, relativeTime, shortHash, utc } from "@/lib/format";
import { EVIDENCE, PLACEHOLDER_NOTE, type Evidence, type Provenance } from "@/lib/evidence";
import { useNow } from "@/lib/clock";
import { Tip } from "./Tooltip";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

// ------------------------------------------------------------ copy

function useCopy() {
  const [copied, setCopied] = useState(false);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: nothing to confirm */
    }
  };
  return { copied, copy };
}

export function CopyButton({ value, label }: { value: string; label: string }) {
  const { copied, copy } = useCopy();
  return (
    <button
      type="button"
      onClick={() => void copy(value)}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-muted hover:bg-raised hover:text-text"
      aria-label={copied ? "Copied" : `Copy ${label}`}
    >
      {copied ? <Check size={14} strokeWidth={1.5} /> : <Copy size={14} strokeWidth={1.5} />}
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied" : ""}
      </span>
    </button>
  );
}

// ------------------------------------------------------------ evidence + provenance

export function EvidenceChip({ kind, compact = false }: { kind: Evidence; compact?: boolean | undefined }) {
  const e = EVIDENCE[kind];
  return (
    <Tip content={e.full}>
      <span
        tabIndex={0}
        role="img"
        className={cx(
          "micro inline-flex h-5 items-center gap-1 rounded-[4px] border px-1.5 align-middle",
          kind === "analysis" ? "border-accent/40 bg-accent/10 text-accent" : "border-line bg-transparent text-muted",
        )}
        aria-label={e.full}
      >
        <span aria-hidden>{e.glyph}</span>
        {!compact && <span>{e.word}</span>}
      </span>
    </Tip>
  );
}

function ProvenanceBody({ p }: { p: Provenance }) {
  const e = EVIDENCE[p.evidence];
  return (
    <div className="space-y-1">
      <div className="font-mono text-[12px]">{p.endpoint}</div>
      <div className="text-muted">
        field <span className="font-mono text-text">{p.field}</span> · {p.source}
      </div>
      <div className="text-muted">{p.fetchedMs ? `retrieved ${utc(Math.floor(p.fetchedMs / 1000))}` : "retrieval time not recorded yet"}</div>
      <div className="text-muted">
        <span aria-hidden>{e.glyph}</span> {e.full}
      </div>
      {p.note ? <div className="text-muted">{p.note}</div> : null}
    </div>
  );
}

/** Wraps a figure so hover and keyboard focus show where it came from. */
export function Prov({ p, children }: { p: Provenance; children: ReactNode }) {
  return (
    <Tip content={<ProvenanceBody p={p} />}>
      <span tabIndex={0} className="cursor-help rounded-[2px] decoration-line-strong decoration-dotted underline-offset-4 hover:underline">
        {children}
      </span>
    </Tip>
  );
}

// ------------------------------------------------------------ data primitives

export function PlaceholderBadge() {
  return (
    <Tip content={PLACEHOLDER_NOTE}>
      <span tabIndex={0} className="micro inline-flex h-5 items-center whitespace-nowrap rounded-[4px] border border-line px-1.5 text-muted align-middle">
        Testnet placeholder
      </span>
    </Tip>
  );
}

/** attoQMS amount: 6 decimals trimmed to 2, exact attoQMS on hover. */
export function Amount({ atto, placeholder = false, unit = true, className }: { atto: bigint; placeholder?: boolean | undefined; unit?: boolean | undefined; className?: string | undefined }) {
  return (
    <span className={cx("inline-flex items-baseline gap-1.5", className)}>
      <span className="num" title={amountTitle(atto)}>
        {formatAmount(atto)}
      </span>
      {unit && <span className="text-muted text-[12px]">QMS</span>}
      {placeholder && <PlaceholderBadge />}
    </span>
  );
}

export function Objective({ value, form, copy = false, className }: { value: bigint; form: "short" | "full"; copy?: boolean | undefined; className?: string | undefined }) {
  return (
    <span className={cx("inline-flex max-w-full items-center gap-1", className)}>
      <span className="min-w-0 font-mono tabular-nums" title={formatObjectiveFull(value)}>
        {form === "short" ? <ShortObjective text={formatObjectiveShort(value)} /> : <FullObjective text={formatObjectiveFull(value)} />}
      </span>
      {copy && <CopyButton value={value.toString()} label="objective value" />}
    </span>
  );
}

/** All digits, allowed to wrap after a comma so a narrow panel never overflows. */
function FullObjective({ text }: { text: string }) {
  return text.split(",").map((group, i) => (
    <Fragment key={i}>
      {i > 0 && (
        <>
          ,<wbr />
        </>
      )}
      {group}
    </Fragment>
  ));
}

const FROM_SUP: Record<string, string> = { "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9", "⁻": "-" };
/** Renders "−4.39 × 10¹⁹" with a real <sup> (monospace fonts lack superscript digits); screen readers get "times 10 to the 19". */
function ShortObjective({ text }: { text: string }) {
  const m = /^(.*) × 10([⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+)$/.exec(text);
  if (!m) return <>{text}</>;
  const exp = [...m[2]!].map((c) => FROM_SUP[c] ?? c).join("");
  return (
    <>
      <span aria-hidden>
        {m[1]} × 10<sup className="ml-0.5 align-super text-[0.6em]">{exp}</sup>
      </span>
      <span className="sr-only">{`${m[1]} times 10 to the ${exp}`}</span>
    </>
  );
}

export function Hash({ value, full = false, copy = true, label = "hash", href }: { value: string; full?: boolean | undefined; copy?: boolean | undefined; label?: string | undefined; href?: string | undefined }) {
  const text = full ? value : shortHash(value);
  const inner = (
    <span className="num break-all" title={value}>
      {text}
    </span>
  );
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      {href ? (
        <a href={href} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1">
          {inner}
          <ExternalLink size={12} strokeWidth={1.5} aria-label="(opens testnet.qmsscan.io)" />
        </a>
      ) : (
        inner
      )}
      {copy && <CopyButton value={value} label={label} />}
    </span>
  );
}

/** 3 × 3 cell glyph: a tiny QUBO matrix in q-neg, q-zero and q-pos. */
export function CellGlyph({ size = 14 }: { size?: number }) {
  const c = ["var(--q-neg)", "var(--q-zero)", "var(--q-pos)", "var(--q-zero)", "var(--q-neg)", "var(--q-zero)", "var(--q-pos)", "var(--q-zero)", "var(--q-neg)"];
  const s = size / 3;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden className="shrink-0">
      {c.map((fill, i) => (
        <rect key={i} x={(i % 3) * s + 0.5} y={Math.floor(i / 3) * s + 0.5} width={s - 1} height={s - 1} rx={1} fill={fill} stroke="var(--line-strong)" strokeWidth={0.5} />
      ))}
    </svg>
  );
}

/**
 * Height: always a link to the block. The QUBO glyph would link to /qubo/{n};
 * that page arrives with the QUBO Explorer stage, so here it is shown inert.
 */
export function Height({ h, glyph = false, className }: { h: number; glyph?: boolean | undefined; className?: string | undefined }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5", className)}>
      <Link href={`/block/${h}`} className="num" aria-label={`Block ${formatHeight(h)}`}>
        {formatHeight(h)}
      </Link>
      {glyph && (
        <Tip content="QUBO problem page: available in a later stage">
          <span tabIndex={0} role="img" aria-label={`QUBO problem for block ${formatHeight(h)}, available in a later stage`} className="opacity-70">
            <CellGlyph size={12} />
          </span>
        </Tip>
      )}
    </span>
  );
}

export function FinalityBadge({ finalized, known = true }: { finalized: boolean; known?: boolean | undefined }) {
  if (!known) return <span className="text-muted text-[12px]">Finality unknown</span>;
  return finalized ? (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-text text-[12px]">
      <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-text" />
      Finalized
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted text-[12px]">
      <span aria-hidden className="inline-block h-2 w-2 rounded-full border border-muted" />
      Unfinalized
    </span>
  );
}

export function LifecycleSteps({ produced = true, enriched, finalized, compact = false }: { produced?: boolean | undefined; enriched: boolean; finalized: boolean; compact?: boolean | undefined }) {
  const steps = [
    { label: "Produced", on: produced },
    { label: "Enriched", on: enriched },
    { label: "Finalized", on: finalized },
  ];
  const current = finalized ? "Finalized" : enriched ? "Enriched" : "Produced";
  return (
    <span className="inline-flex items-center gap-1" role="img" aria-label={`Lifecycle: ${steps.map((s) => `${s.label} ${s.on ? "done" : "not yet"}`).join(", ")}`}>
      {steps.map((s) => (
        <span
          key={`${s.label}-${s.on}`}
          title={s.label}
          className={cx("inline-block h-1.5 rounded-[1px]", compact ? "w-3" : "w-5", s.on ? "bg-text" : "bg-line-strong", s.on && s.label === current && "step-pulse")}
        />
      ))}
      {!compact && <span className="ml-1.5 text-[12px] text-muted">{current}</span>}
    </span>
  );
}

export function RelativeTime({ unix, className }: { unix: number; className?: string | undefined }) {
  const now = useNow();
  return (
    <time dateTime={new Date(unix * 1000).toISOString()} title={utc(unix)} className={cx("whitespace-nowrap", className)} suppressHydrationWarning>
      {now ? relativeTime(unix, now) : utc(unix)}
    </time>
  );
}

export { cx };
