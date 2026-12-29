"use client";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { QuboInstance } from "@qms-pouw/qubo-engine";
import { WINDOW, clampStart, coefficientWindow } from "@/lib/coefficients";
import { formatInteger } from "@/lib/format";
import { cx } from "../ui/primitives";
import { Field } from "../ui/layout";

function StartInput({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const apply = () => {
    const next = /^\d{1,9}$/.test(text.trim()) ? Math.min(max, Number(text)) : value;
    onChange(next);
    setText(String(next));
  };
  return (
    <label className="flex items-center gap-2 text-[13px] text-muted">
      {label}
      <input
        value={text}
        inputMode="numeric"
        onChange={(e) => setText(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => e.key === "Enter" && apply()}
        className="num h-9 w-20 rounded-[4px] border border-line-strong bg-bg px-2 text-text max-md:h-11"
      />
    </label>
  );
}

/** Range of the matrix, and a movable window of its exact coefficients. */
export function CoefficientWindow({ instance, solution }: { instance: QuboInstance; solution: string }) {
  const { n } = instance;
  const [row, setRow] = useState(0);
  const [col, setCol] = useState(0);
  const cells = useMemo(() => coefficientWindow(instance, solution, row, col), [instance, solution, row, col]);
  const max = clampStart(n, n);
  const move = (dr: number, dc: number) => {
    setRow((r) => clampStart(r + dr * WINDOW, n));
    setCol((c) => clampStart(c + dc * WINDOW, n));
  };
  const btn = "inline-flex h-9 w-9 items-center justify-center rounded-[4px] border border-line-strong hover:bg-raised disabled:cursor-not-allowed disabled:opacity-40 max-md:h-11 max-md:w-11";
  const last = (from: number) => Math.min(n, from + WINDOW) - 1;
  const showing = `Rows ${row} to ${last(row)}, columns ${col} to ${last(col)}`;
  return (
    <div className="space-y-4">
      <dl>
        <Field label="Stored values">
          <span className="num">{formatInteger(instance.tri.length)}</span> <span className="text-muted">(one triangle and the diagonal; the matrix is symmetric)</span>
        </Field>
        <Field label="Smallest">
          <span className="num">{formatInteger(instance.minValue)}</span>
        </Field>
        <Field label="Largest">
          <span className="num">{formatInteger(instance.maxValue)}</span>
        </Field>
      </dl>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <StartInput label="First row" value={row} max={max} onChange={setRow} />
        <StartInput label="First column" value={col} max={max} onChange={setCol} />
        <div className="flex gap-1">
          <button type="button" className={btn} aria-label="Previous columns" disabled={col === 0} onClick={() => move(0, -1)}>
            <ArrowLeft size={16} strokeWidth={1.5} aria-hidden />
          </button>
          <button type="button" className={btn} aria-label="Next columns" disabled={col === max} onClick={() => move(0, 1)}>
            <ArrowRight size={16} strokeWidth={1.5} aria-hidden />
          </button>
          <button type="button" className={btn} aria-label="Previous rows" disabled={row === 0} onClick={() => move(-1, 0)}>
            <ArrowUp size={16} strokeWidth={1.5} aria-hidden />
          </button>
          <button type="button" className={btn} aria-label="Next rows" disabled={row === max} onClick={() => move(1, 0)}>
            <ArrowDown size={16} strokeWidth={1.5} aria-hidden />
          </button>
        </div>
        <p role="status" className="text-[12px] text-muted">
          {showing}
        </p>
      </div>
      <div className="relative overflow-x-auto rounded-[4px] border border-line" tabIndex={0} role="region" aria-label="Coefficients">
        <table className="num w-full border-collapse text-right text-[12px]">
          <caption className="sr-only">Coefficients. {showing}</caption>
          <thead>
            <tr className="border-b border-line text-muted">
              <th scope="col" className="sticky left-0 bg-surface px-3 py-2 text-left font-normal">
                Row
              </th>
              {cells[0]?.map((c) => (
                <th key={c.col} scope="col" className="px-3 py-2 font-normal">
                  {c.col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cells.map((r) => (
              <tr key={r[0]!.row} className="border-b border-line last:border-b-0">
                <th scope="row" className="sticky left-0 bg-surface px-3 py-2 text-left font-normal text-muted">
                  {r[0]!.row}
                </th>
                {r.map((c) => (
                  <td key={c.col} data-counted={c.counted || undefined} className={cx("whitespace-nowrap px-3 py-2", c.counted ? "bg-accent/15 text-text" : "text-muted")}>
                    {formatInteger(c.value)}
                    {c.counted && <span className="sr-only">, counted</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[12px] text-muted">
        Shaded values count towards the objective, because both variables are 1 in the reported solution. Rows and columns are numbered from 0 to {formatInteger(n - 1)}.
      </p>
    </div>
  );
}
