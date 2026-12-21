import { QuboError } from "./errors.js";

/** A binary assignment. Character i of the QMS solution string is variable i (0-based). */
export interface Solution {
  readonly n: number;
  /** 0/1 per variable. */
  readonly bits: Uint8Array;
  /** Indices of variables set to 1, ascending. */
  readonly ones: Int32Array;
}

/** Parses a '0'/'1' string. Throws QuboError("bad_solution") on any other character. */
export function parseSolution(s: string, expectedLength?: number): Solution {
  if (expectedLength !== undefined && s.length !== expectedLength)
    throw new QuboError("bad_solution", `The solution has ${s.length} characters; expected ${expectedLength}.`, {
      length: s.length,
      expected: expectedLength,
    });
  const bits = new Uint8Array(s.length);
  let k = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x31) {
      bits[i] = 1;
      k++;
    } else if (c !== 0x30) {
      throw new QuboError("bad_solution", `Solution character ${i} is "${s[i]}"; only 0 and 1 are allowed.`, { index: i });
    }
  }
  const ones = new Int32Array(k);
  for (let i = 0, j = 0; i < bits.length; i++) if (bits[i]) ones[j++] = i;
  return { n: s.length, bits, ones };
}

export function solutionFromBits(bits: ArrayLike<number>): Solution {
  let s = "";
  for (let i = 0; i < bits.length; i++) s += bits[i] ? "1" : "0";
  return parseSolution(s);
}

export const solutionToString = (sol: Solution): string => Array.from(sol.bits, (b) => (b ? "1" : "0")).join("");
