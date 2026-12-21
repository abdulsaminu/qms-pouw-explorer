"use client";
import { useId, useState, type ReactNode } from "react";
import type { Point } from "@/lib/series";
import { formatHeight } from "@/lib/format";

export interface SparkSeries {
  name: string;
  points: Point[];
  /** CSS colour; structural greys or accent (never verified/mismatch). */
  color: string;
  /** Formats the exact value for the tooltip and table. */
  format: (exact: string) => string;
}

/**
 * Sparkline (40 px). Lightweight SVG rather than ECharts: tiles need no axes,
 * and this keeps the Overview bundle small. It follows the shared chart rules:
 * gaps for missing data, crosshair tooltip with the exact value, an aria
 * summary, and "View as table".
 */
export function Sparkline({ series, summary, height = 40, tableCaption }: { series: SparkSeries[]; summary: string; height?: number; tableCaption: ReactNode }) {
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const base = series[0]?.points ?? [];
  const n = base.length;
  const all = series.flatMap((s) => s.points.map((p) => p.y).filter((y): y is number => y != null));
  const lo = all.length ? Math.min(...all) : 0;
  const hi = all.length ? Math.max(...all) : 1;
  const span = hi - lo || 1;
  const W = 300;
  const x = (i: number) => (n <= 1 ? W / 2 : (i / (n - 1)) * W);
  const y = (v: number) => height - 3 - ((v - lo) / span) * (height - 6);

  const path = (pts: Point[]) => {
    let d = "";
    let pen = false;
    pts.forEach((p, i) => {
      if (p.y == null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`;
      pen = true;
    });
    return d;
  };

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  const hp = hover != null ? base[hover] : undefined;
  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${height}`}
        preserveAspectRatio="none"
        className="block w-full touch-none"
        style={{ height }}
        role="img"
        aria-label={summary}
        onPointerMove={n ? onMove : undefined}
        onPointerLeave={() => setHover(null)}
        onPointerDown={n ? onMove : undefined}
      >
        <line x1={0} x2={W} y1={height - 0.5} y2={height - 0.5} stroke="var(--line)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {series.map((s) => (
          <path key={s.name} d={path(s.points)} fill="none" stroke={s.color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        ))}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={0} y2={height} stroke="var(--line-strong)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
      </svg>
      {hp && (
        <div className="pointer-events-none absolute -top-2 right-0 z-10 -translate-y-full rounded-[4px] border border-line-strong bg-raised px-2 py-1 text-[11px] leading-[14px]" style={{ boxShadow: "var(--popover-shadow)" }}>
          <div className="text-muted">Block {formatHeight(hp.height)}</div>
          {series.map((s) => {
            const p = s.points[hover!];
            return (
              <div key={s.name} className="num text-[11px]">
                {s.name}: {p?.exact != null ? s.format(p.exact) : "pending"}
              </div>
            );
          })}
        </div>
      )}
      <button type="button" className="micro mt-1 text-muted hover:text-text" aria-expanded={table} aria-controls={`${id}-t`} onClick={() => setTable(!table)}>
        {table ? "Hide table" : "View as table"}
      </button>
      {table && (
        <div id={`${id}-t`} className="mt-2 max-h-48 overflow-auto rounded-[4px] border border-line">
          <table className="w-full text-[12px]">
            <caption className="sr-only">{tableCaption}</caption>
            <thead className="sticky top-0 bg-surface">
              <tr>
                <th scope="col" className="label px-2 py-1 text-left">
                  Height
                </th>
                {series.map((s) => (
                  <th key={s.name} scope="col" className="label px-2 py-1 text-right">
                    {s.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...base.keys()].reverse().map((i) => (
                <tr key={base[i]!.height} className="border-t border-line">
                  <td className="num px-2 py-0.5">{formatHeight(base[i]!.height)}</td>
                  {series.map((s) => {
                    const p = s.points[i];
                    return (
                      <td key={s.name} className="num px-2 py-0.5 text-right">
                        {p?.exact != null ? s.format(p.exact) : <span className="text-pending-fg">pending</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
