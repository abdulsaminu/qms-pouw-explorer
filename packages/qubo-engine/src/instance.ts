/**
 * In-memory QUBO instance.
 *
 * Storage follows the Matrix Market convention for a symmetric dense array,
 * verified on QMS Testnet 2 in Phase 1: the lower triangle including the
 * diagonal, column by column. For n = 1024 that is n(n+1)/2 = 524,800 stored
 * values representing a full symmetric matrix of n² = 1,048,576 entries.
 *
 * Values are integers held exactly in a Float64Array. The parser guarantees
 * every value is within ±(2^53 − 1), so each is an exact double. All sums are
 * accumulated in BigInt.
 */

/** Identifiers QMS writes into the instance file's comment line. */
export interface InstanceHeader {
  executionBlockNumber: number | null;
  executionBlockHash: string | null;
  beaconParentRoot: string | null;
  instanceHash: string | null;
  /** The comment line as found, without the leading "%". */
  raw: string;
}

export interface QuboInstance {
  /** Number of variables (matrix dimension). */
  readonly n: number;
  /** Lower triangle incl. diagonal, column-major; length n(n+1)/2. */
  readonly tri: Float64Array;
  /** Identifiers parsed from the QMS comment line, or null when the file has none. */
  readonly header: InstanceHeader | null;
  /** All comment lines, without the leading "%" (capped). */
  readonly comments: readonly string[];
  /** Smallest and largest stored value. */
  readonly minValue: number;
  readonly maxValue: number;
  /** Compressed and decompressed byte counts, when known. */
  readonly bytesIn: number;
  readonly bytesDecoded: number;
}

/** Number of stored values for an n × n symmetric array. */
export const storedCount = (n: number): number => (n * (n + 1)) / 2;

/** Offset of the first stored value of column j. */
export const columnOffset = (n: number, j: number): number => j * n - (j * (j - 1)) / 2;

/** Index into `tri` of entry (i, j) of the full symmetric matrix (0-based, either order). */
export function triIndex(n: number, i: number, j: number): number {
  const r = i >= j ? i : j;
  const c = i >= j ? j : i;
  return columnOffset(n, c) + (r - c);
}

/** Entry Q[i][j] of the full symmetric matrix as an exact number. */
export function entry(inst: QuboInstance, i: number, j: number): number {
  if (i < 0 || j < 0 || i >= inst.n || j >= inst.n) throw new RangeError(`index (${i}, ${j}) outside ${inst.n} × ${inst.n}`);
  return inst.tri[triIndex(inst.n, i, j)]!;
}

/** Builds an instance from a full symmetric matrix (testing and tooling only). */
export function instanceFromDense(q: readonly (readonly number[])[]): QuboInstance {
  const n = q.length;
  const tri = new Float64Array(storedCount(n));
  let k = 0;
  let min = Infinity;
  let max = -Infinity;
  for (let j = 0; j < n; j++) {
    for (let i = j; i < n; i++) {
      const v = q[i]![j]!;
      if (v !== q[j]![i]) throw new RangeError(`matrix is not symmetric at (${i}, ${j})`);
      if (!Number.isSafeInteger(v)) throw new RangeError(`value at (${i}, ${j}) is not a safe integer`);
      tri[k++] = v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  return { n, tri, header: null, comments: [], minValue: n ? min : 0, maxValue: n ? max : 0, bytesIn: 0, bytesDecoded: 0 };
}
