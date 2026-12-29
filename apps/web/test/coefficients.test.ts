import { beforeAll, describe, expect, it } from "vitest";
import { instanceFromDense, parseInstance, type QuboInstance } from "@qms-pouw/qubo-engine";
import { clampStart, coefficientWindow } from "@/lib/coefficients";
import { parseHeight } from "@/lib/format";

/** The file's own text, read independently of the engine: BigInt values, lower triangle, column by column. */
async function rawValues(bytes: Uint8Array) {
  const text = await new Response(new Blob([bytes.slice()]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  const at = text.search(/^1024 1024$/m);
  const v = text.slice(at + "1024 1024".length).trim().split(/\s+/);
  return (r: number, c: number) => {
    const [i, j] = r >= c ? [r, c] : [c, r];
    let k = 0;
    for (let x = 0; x < j; x++) k += 1024 - x;
    return BigInt(v[k + i - j]!);
  };
}

describe.each([1, 179940, 179949])("coefficient window, saved real matrix of block %i", (h) => {
  let inst: QuboInstance;
  let solution: string;
  let raw: (r: number, c: number) => bigint;
  beforeAll(async () => {
    const bytes = await loadFixtureBytes(`fixtures/qubo/${h}/instance.mtx.gz`);
    inst = await parseInstance(bytes);
    raw = await rawValues(bytes);
    solution = (JSON.parse(new TextDecoder().decode(await loadFixtureBytes(`fixtures/qubo/${h}/meta.json`))) as { solution: string }).solution;
  });

  it.each([
    [0, 0],
    [0, 1016],
    [1016, 0],
    [1016, 1016],
    [500, 497],
  ])("at row %i, column %i: every value equals the file's own text", (r, c) => {
    const w = coefficientWindow(inst, solution, r, c);
    expect(w).toHaveLength(8);
    for (const cell of w.flat()) {
      expect(cell.value).toBe(raw(cell.row, cell.col));
      expect(cell.counted).toBe(solution[cell.row] === "1" && solution[cell.col] === "1");
    }
    expect([w[0]![0]!.row, w[0]![0]!.col, w[7]![7]!.row, w[7]![7]!.col]).toEqual([r, c, r + 7, c + 7]);
  });

  it("is symmetric", () => {
    const [a, b] = [coefficientWindow(inst, solution, 10, 900), coefficientWindow(inst, solution, 900, 10)];
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) expect(a[i]![j]!.value).toBe(b[j]![i]!.value);
  });
});

describe("window limits", () => {
  it("stays inside the matrix", () => {
    expect([-5, 0, 3.9, 1016, 1020, 5000, Number.NaN].map((x) => clampStart(x, 1024))).toEqual([0, 0, 3, 1016, 1016, 1016, 0]);
  });
  it("a matrix smaller than the window is shown whole", () => {
    const w = coefficientWindow(instanceFromDense([[1, -2], [-2, 3]]), "10", 7, 7);
    expect(w.map((r) => r.map((c) => c.value))).toEqual([[1n, -2n], [-2n, 3n]]);
    expect(w.flat().map((c) => c.counted)).toEqual([true, false, false, false]);
  });
});

describe("parseHeight", () => {
  it("accepts plain digits only", () => {
    expect(["0", "179940", "", "-1", "1.5", "0x10", "latest", "9999999999999"].map(parseHeight)).toEqual([0, 179940, null, null, null, null, null, null]);
  });
});
