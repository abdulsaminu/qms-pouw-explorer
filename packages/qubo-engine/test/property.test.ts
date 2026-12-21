import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { instanceFromDense, localFields, objective, parseInstance, singleFlipDeltas, solutionFromBits } from "../src/index.js";
import { denseObjective, enc, toMatrixMarket } from "./helpers.js";

/** Random symmetric integer matrix, n ≤ 12, values within ±2^52 (the observed QMS range). */
const symmetric = fc.integer({ min: 1, max: 12 }).chain((n) =>
  fc.array(fc.integer({ min: -(2 ** 52), max: 2 ** 52 }), { minLength: (n * (n + 1)) / 2, maxLength: (n * (n + 1)) / 2 }).map((vals) => {
    const q = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    let k = 0;
    for (let j = 0; j < n; j++)
      for (let i = j; i < n; i++) {
        q[i]![j] = vals[k]!;
        q[j]![i] = vals[k++]!;
      }
    return q;
  }),
);

const bitsOf = (mask: number, n: number) => Array.from({ length: n }, (_, i) => (mask >> i) & 1);

describe("objective: property-based against dense brute force", () => {
  it("equals xᵀQx for every one of the 2ⁿ solutions", () => {
    fc.assert(
      fc.property(symmetric, (q) => {
        const inst = instanceFromDense(q);
        const n = q.length;
        for (let m = 0; m < 1 << n; m++) {
          const bits = bitsOf(m, n);
          expect(objective(inst, solutionFromBits(bits))).toBe(denseObjective(q, bits));
        }
      }),
      { numRuns: 60 },
    );
  });

  it("single-flip Δ equals the recomputed objective difference", () => {
    fc.assert(
      fc.property(symmetric, fc.nat(), (q, seed) => {
        const n = q.length;
        const inst = instanceFromDense(q);
        const bits = bitsOf(seed % (1 << n), n);
        const sol = solutionFromBits(bits);
        const base = objective(inst, sol);
        const deltas = singleFlipDeltas(inst, sol, localFields(inst, sol));
        for (let i = 0; i < n; i++) {
          const flipped = [...bits];
          flipped[i] = 1 - flipped[i]!;
          expect(deltas[i]).toBe(objective(inst, solutionFromBits(flipped)) - base);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("local fields equal Σⱼ Qᵢⱼ xⱼ", () => {
    fc.assert(
      fc.property(symmetric, fc.nat(), (q, seed) => {
        const n = q.length;
        const bits = bitsOf(seed % (1 << n), n);
        const h = localFields(instanceFromDense(q), solutionFromBits(bits));
        for (let i = 0; i < n; i++) {
          let s = 0n;
          for (let j = 0; j < n; j++) if (bits[j]) s += BigInt(q[i]![j]!);
          expect(h[i]).toBe(s);
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe("parser: round trip", () => {
  it("parsing a written Matrix Market file returns the same matrix", async () => {
    await fc.assert(
      fc.asyncProperty(symmetric, async (q) => {
        const inst = await parseInstance(enc(toMatrixMarket(q, "round trip")));
        expect(Array.from(inst.tri)).toEqual(Array.from(instanceFromDense(q).tri));
      }),
      { numRuns: 100 },
    );
  });
});
