import { describe, expect, it } from "vitest";
import { entry, parseHeaderComment, parseInstance, QuboError, type QuboErrorCode } from "../src/index.js";
import { chunked, enc, gzip, HEX, toMatrixMarket } from "./helpers.js";

const Q3 = [
  [5, -2, 7],
  [-2, -9, 0],
  [7, 0, 4],
];

async function rejects(src: Uint8Array | string, code: QuboErrorCode) {
  const bytes = typeof src === "string" ? enc(src) : src;
  const err = await parseInstance(bytes).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(QuboError);
  expect((err as QuboError).code).toBe(code);
  return err as QuboError;
}

describe("parseInstance: valid input", () => {
  it("reads column-major lower triangle into the full symmetric matrix", async () => {
    const inst = await parseInstance(enc(toMatrixMarket(Q3)));
    expect(inst.n).toBe(3);
    expect(Array.from(inst.tri)).toEqual([5, -2, 7, -9, 0, 4]);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) expect(entry(inst, i, j)).toBe(Q3[i]![j]);
    expect(inst.minValue).toBe(-9);
    expect(inst.maxValue).toBe(7);
  });

  it("accepts gzip and plain text, CRLF line endings, blank lines and several comments", async () => {
    const text = toMatrixMarket(Q3, "first", "\r\n").replace("3 3", "% second\r\n\r\n3 3");
    const a = await parseInstance(enc(text));
    const b = await parseInstance(await gzip(enc(text)));
    expect(Array.from(b.tri)).toEqual(Array.from(a.tri));
    expect(a.comments).toEqual(["first", "second"]);
  });

  it("is independent of chunk boundaries (1-byte chunks, compressed and not)", async () => {
    const text = enc(toMatrixMarket(Q3, "hello"));
    const one = await parseInstance(chunked(text, 1));
    const gz = await parseInstance(chunked(await gzip(text), 1));
    expect(Array.from(one.tri)).toEqual([5, -2, 7, -9, 0, 4]);
    expect(Array.from(gz.tri)).toEqual([5, -2, 7, -9, 0, 4]);
  });

  it("accepts the largest exact values ±(2^53 − 1) and explicit + signs", async () => {
    const m = Number.MAX_SAFE_INTEGER;
    const txt = `%%MatrixMarket matrix array integer symmetric\n2 2\n+${m}\n-${m}\n0\n`;
    const inst = await parseInstance(enc(txt));
    expect(Array.from(inst.tri)).toEqual([m, -m, 0]);
  });

  it("accepts a final value without a trailing newline", async () => {
    const inst = await parseInstance(enc("%%MatrixMarket matrix array integer symmetric\n1 1\n42"));
    expect(Array.from(inst.tri)).toEqual([42]);
  });

  it("parses the QMS header comment into identifiers", async () => {
    const c = `QUBO PoUW instance for execution block 179949 (${HEX("a")}), beacon parent root ${HEX("b")}, instance hash ${HEX("C")}`;
    const inst = await parseInstance(enc(toMatrixMarket(Q3, c)));
    expect(inst.header).toEqual({
      executionBlockNumber: 179949,
      executionBlockHash: HEX("a"),
      beaconParentRoot: HEX("b"),
      instanceHash: HEX("c"),
      raw: c,
    });
  });

  it("returns a null header for files without QMS identifiers", async () => {
    expect((await parseInstance(enc(toMatrixMarket(Q3, "made by hand")))).header).toBeNull();
    expect(parseHeaderComment("nothing here")).toBeNull();
  });

  it("reports progress by source bytes", async () => {
    const gz = await gzip(enc(toMatrixMarket(Q3)));
    const seen: number[] = [];
    await parseInstance(chunked(gz, 7), { totalBytes: gz.length, onProgress: (p) => seen.push(p.bytesIn) });
    expect(seen.at(-1)).toBe(gz.length);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
  });
});

describe("parseInstance: rejects malformed files", () => {
  const ok = (body: string, size = "2 2") => `%%MatrixMarket matrix array integer symmetric\n${size}\n${body}`;

  it("empty input", () => rejects("", "empty_input"));
  it("missing banner", () => rejects("2 2\n1\n2\n3\n", "bad_banner"));
  it("coordinate format", () => rejects("%%MatrixMarket matrix coordinate integer symmetric\n2 2 3\n", "unsupported_format"));
  it("real field", () => rejects("%%MatrixMarket matrix array real symmetric\n2 2\n1\n2\n3\n", "unsupported_format"));
  it("general symmetry", () => rejects("%%MatrixMarket matrix array integer general\n2 2\n", "unsupported_format"));
  it("non-square", () => rejects(ok("1\n2\n3\n", "2 3"), "not_square"));
  it("size line with three numbers", () => rejects(ok("1\n", "2 2 3"), "bad_size"));
  it("no size line", () => rejects("%%MatrixMarket matrix array integer symmetric\n% only a comment\n", "bad_size"));
  it("dimension above the limit", async () => {
    await rejects(ok("", "5000 5000"), "too_large");
  });
  it("too few values", async () => {
    const e = await rejects(ok("1\n2\n"), "too_few_values");
    expect(e.detail).toEqual({ expected: 3, found: 2 });
  });
  it("too many values", () => rejects(ok("1\n2\n3\n4\n"), "too_many_values"));
  it("decimal value", () => rejects(ok("1\n2.5\n3\n"), "bad_value"));
  it("exponent notation", () => rejects(ok("1\n2e3\n3\n"), "bad_value"));
  it("sign without digits", () => rejects(ok("1\n-\n3\n"), "bad_value"));
  it("comment inside the data", () => rejects(ok("1\n% x\n2\n3\n"), "bad_value"));
  it("value beyond 2^53 − 1 (explicit range error)", async () => {
    const e = await rejects(ok(`1\n9007199254740992\n3\n`), "unsupported_coefficient_range");
    expect(e.message).toMatch(/2\^53/);
  });
  it("negative value beyond the range", () => rejects(ok(`1\n-99999999999999999999\n3\n`), "unsupported_coefficient_range"));
  it("corrupt gzip", async () => {
    const gz = await gzip(enc(ok("1\n2\n3\n")));
    const bad = gz.slice(0, 18); // header + truncated deflate stream
    const e = await parseInstance(bad).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(QuboError);
    expect(["gzip_error", "too_few_values", "bad_size", "empty_input"]).toContain((e as QuboError).code);
  });
  it("abort signal stops parsing", async () => {
    const ac = new AbortController();
    ac.abort();
    const e: unknown = await parseInstance(enc(ok("1\n2\n3\n")), { signal: ac.signal }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(QuboError);
    expect((e as QuboError).code).toBe("aborted");
  });
});
