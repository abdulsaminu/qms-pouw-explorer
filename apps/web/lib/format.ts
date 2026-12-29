import { ATTO_PER_QMS, attoToQmsExact } from "@qms-pouw/qms-data";

/**
 * Phase 3 display formats. Every number on screen goes through one of these
 * (via a primitive), so amounts and objectives stay BigInt until the last step.
 */

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
export const MINUS = "\u2212";

/** 179949 → "179,949" */
export function formatHeight(h: number | bigint): string {
  return group(BigInt(h).toString());
}

/** A height from a URL segment, or null when it is not one. */
export function parseHeight(raw: string): number | null {
  if (!/^\d{1,12}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

/** Integer with comma groups and a true minus sign. */
export function formatInteger(v: bigint | number): string {
  const b = BigInt(v);
  return (b < 0n ? MINUS : "") + group((b < 0n ? -b : b).toString());
}

/**
 * attoQMS → QMS: 6 decimals, truncated (never rounded up), trailing zeros
 * trimmed to a minimum of 2. Positive amounts below 0.000001 read "< 0.000001".
 */
export function formatAmount(atto: bigint): string {
  if (atto > 0n && atto < 10n ** 12n) return "< 0.000001";
  if (atto < 0n && -atto < 10n ** 12n) return `> ${MINUS}0.000001`;
  const neg = atto < 0n;
  const abs = neg ? -atto : atto;
  const whole = group((abs / ATTO_PER_QMS).toString());
  let frac = (abs % ATTO_PER_QMS).toString().padStart(18, "0").slice(0, 6);
  frac = frac.replace(/0+$/, "");
  if (frac.length < 2) frac = frac.padEnd(2, "0");
  return `${neg ? MINUS : ""}${whole}.${frac}`;
}

/** Exact amount for the hover title: attoQMS integer and the full QMS decimal. */
export function amountTitle(atto: bigint): string {
  return `${formatInteger(atto)} attoQMS (${attoToQmsExact(atto)} QMS)`;
}

const SUP: Record<string, string> = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "-": "⁻" };
const sup = (n: number) => String(n).replace(/./g, (c) => SUP[c] ?? c);

/**
 * Objective short form for tiles: 3 significant figures, "−4.39 × 10¹⁹".
 * Computed from the decimal string (no Number conversion), truncating.
 * Magnitudes below 1,000 print in full.
 */
export function formatObjectiveShort(v: bigint): string {
  const neg = v < 0n;
  const digits = (neg ? -v : v).toString();
  if (digits.length <= 3) return (neg ? MINUS : "") + digits;
  const exp = digits.length - 1;
  const mantissa = `${digits[0]}.${digits.slice(1, 3)}`;
  return `${neg ? MINUS : ""}${mantissa} × 10${sup(exp)}`;
}

/** Objective full form for panels: "−43,887,380,526,172,163,756". */
export const formatObjectiveFull = formatInteger;

/** 0x4f4b18…4cb9 (6 + 4 hex characters after the 0x prefix). */
export function shortHash(h: string): string {
  if (!/^0x[0-9a-fA-F]+$/.test(h) || h.length <= 14) return h;
  return `${h.slice(0, 8)}…${h.slice(-4)}`;
}

/** Relative time: "now", "12 s ago", "4 min ago", "3 h ago", "2 d ago". */
export function relativeTime(unixSeconds: number, nowMs: number): string {
  const s = Math.max(0, Math.round(nowMs / 1000 - unixSeconds));
  if (s < 2) return "now";
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** UTC timestamp for hover titles: "2026-12-21 17:08:38 UTC". */
export function utc(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
}

/** Duration: one decimal under 10 s ("9.7 s"), whole seconds to a minute, then "1 min 12 s". */
export function formatDuration(ms: number): string {
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 60) return `${Math.round(s)} s`;
  const m = Math.floor(s / 60);
  const r = Math.round(s - m * 60);
  return r ? `${m} min ${r} s` : `${m} min`;
}

/** Percentage with one decimal: 12.5 → "12.5%". */
export const formatPercent = (p: number) => `${p.toFixed(1)}%`;

/** Presentation scaling for charts only: attoQMS → QMS as a Number (6-decimal precision). */
export const scaleQms = (atto: bigint): number => Number(atto / 10n ** 12n) / 1e6;
