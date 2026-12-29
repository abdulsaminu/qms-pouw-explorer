import { entry, type QuboInstance } from "@qms-pouw/qubo-engine";

/** Rows and columns shown at once. */
export const WINDOW = 8;

/** The first index of a window that stays inside the matrix. */
export function clampStart(start: number, n: number, size = WINDOW): number {
  const max = Math.max(0, n - size);
  return Number.isFinite(start) ? Math.min(max, Math.max(0, Math.trunc(start))) : 0;
}

export interface Cell {
  row: number;
  col: number;
  /** Exact: the parser accepts only integers within ±(2^53 − 1). */
  value: bigint;
  /** Both variables are 1 in the reported solution, so the value is part of the objective. */
  counted: boolean;
}

/** A size × size window of the full symmetric matrix, with exact values. */
export function coefficientWindow(inst: QuboInstance, solution: string, row: number, col: number, size = WINDOW): Cell[][] {
  const span = Math.min(size, inst.n);
  const r0 = clampStart(row, inst.n, size);
  const c0 = clampStart(col, inst.n, size);
  return Array.from({ length: span }, (_, i) =>
    Array.from({ length: span }, (_, j) => {
      const [r, c] = [r0 + i, c0 + j];
      return { row: r, col: c, value: BigInt(entry(inst, r, c)), counted: solution[r] === "1" && solution[c] === "1" };
    }),
  );
}
