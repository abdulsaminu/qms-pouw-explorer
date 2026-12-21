import { QuboError } from "./errors.js";
import { columnOffset, type QuboInstance } from "./instance.js";
import { parseSolution, type Solution } from "./solution.js";

const asSolution = (inst: QuboInstance, s: Solution | string): Solution => {
  const sol = typeof s === "string" ? parseSolution(s) : s;
  if (sol.n !== inst.n)
    throw new QuboError("size_mismatch", `The solution has ${sol.n} variables; the instance has ${inst.n}.`, { solution: sol.n, instance: inst.n });
  return sol;
};

/**
 * Exact objective f(x) = xᵀQx over the full symmetric matrix, x ∈ {0,1}ⁿ:
 *
 *   f(x) = Σᵢ Qᵢᵢ xᵢ + 2 · Σ_{i>j} Qᵢⱼ xᵢ xⱼ
 *
 * This is the convention verified exactly against QMS-reported values in
 * Phase 1. Only pairs of 1-bits contribute, so the cost is O(k²) for k ones
 * (about 200,000 BigInt additions at k ≈ 630). Every addition is BigInt.
 */
export function objective(inst: QuboInstance, solution: Solution | string): bigint {
  const sol = asSolution(inst, solution);
  const { n, tri } = inst;
  const ones = sol.ones;
  let diag = 0n;
  let off = 0n;
  for (let a = 0; a < ones.length; a++) {
    const j = ones[a]!; // column (smaller index)
    const base = columnOffset(n, j) - j; // tri index of (i, j) = base + i
    diag += BigInt(tri[base + j]!);
    for (let b = a + 1; b < ones.length; b++) off += BigInt(tri[base + ones[b]!]!);
  }
  return diag + 2n * off;
}

/** Local fields hᵢ = Σⱼ Qᵢⱼ xⱼ (j over all variables, including j = i). O(n · k). */
export function localFields(inst: QuboInstance, solution: Solution | string): bigint[] {
  const sol = asSolution(inst, solution);
  const { n, tri } = inst;
  const h: bigint[] = new Array<bigint>(n);
  for (let i = 0; i < n; i++) {
    let s = 0n;
    for (const j of sol.ones) {
      const r = i >= j ? i : j;
      const c = i >= j ? j : i;
      s += BigInt(tri[columnOffset(n, c) + (r - c)]!);
    }
    h[i] = s;
  }
  return h;
}

/**
 * Change in objective from flipping each single variable:
 *
 *   Δᵢ = (1 − 2xᵢ) · (Qᵢᵢ + 2 · (hᵢ − Qᵢᵢ xᵢ))
 *
 * Negative Δᵢ means the flip lowers the objective. Pass precomputed local
 * fields to avoid recomputing them.
 */
export function singleFlipDeltas(inst: QuboInstance, solution: Solution | string, fields?: readonly bigint[]): bigint[] {
  const sol = asSolution(inst, solution);
  const h = fields ?? localFields(inst, sol);
  const { n, tri } = inst;
  const d: bigint[] = new Array<bigint>(n);
  for (let i = 0; i < n; i++) {
    const qii = BigInt(tri[columnOffset(n, i)]!);
    const x = sol.bits[i] ? 1n : 0n;
    d[i] = (1n - 2n * x) * (qii + 2n * (h[i]! - qii * x));
  }
  return d;
}
