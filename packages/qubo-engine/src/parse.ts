import { QuboError } from "./errors.js";
import { storedCount, type InstanceHeader, type QuboInstance } from "./instance.js";

export type InstanceSource = ReadableStream<Uint8Array> | Uint8Array | ArrayBuffer | Blob;

export interface ParseProgress {
  /** Bytes read from the source (compressed bytes for a gzip file). */
  bytesIn: number;
  /** Total source bytes, when the caller knows it (e.g. Content-Length). */
  totalBytes: number | null;
  /** Stored values parsed so far, and how many are expected (0 until the size line is read). */
  values: number;
  expectedValues: number;
}

export interface ParseOptions {
  /** Called at most once per chunk. */
  onProgress?: (p: ParseProgress) => void;
  /** Total source bytes for progress reporting (e.g. the server's Content-Length). */
  totalBytes?: number;
  signal?: AbortSignal;
  /** Largest accepted dimension. Default 4096 (about 67 MB of Float64 storage). */
  maxN?: number;
}

const MAX_SAFE = Number.MAX_SAFE_INTEGER; // 2^53 − 1
const MAX_COMMENTS = 32;
const MAX_HEADER_LINE = 8192;
const HEX32 = /0x[0-9a-fA-F]{64}/;

/**
 * Parses a QMS QUBO instance: a gzip (or plain) Matrix Market file of type
 * `matrix array integer symmetric`. The input is consumed as a stream and
 * integers are written straight into a Float64Array; the ~9 MB text is never
 * held as one string.
 *
 * Rejects, with a QuboError, anything that is not exactly n(n+1)/2 integers
 * within ±(2^53 − 1) after a valid banner and square size line.
 */
export async function parseInstance(source: InstanceSource, opts: ParseOptions = {}): Promise<QuboInstance> {
  const maxN = opts.maxN ?? 4096;
  const raw = toStream(source);
  const totalBytes = opts.totalBytes ?? (source instanceof Uint8Array ? source.byteLength : source instanceof ArrayBuffer ? source.byteLength : null);

  // Count source bytes and sniff the gzip magic number on the way through.
  let bytesIn = 0;
  const counted = raw.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctl) {
        bytesIn += chunk.byteLength;
        ctl.enqueue(chunk);
      },
    }),
  );
  const [probe, rest] = await peek(counted, 2);
  const isGzip = probe.length >= 2 && probe[0] === 0x1f && probe[1] === 0x8b;
  const decoded = isGzip ? rest.pipeThrough(new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>) : rest;

  const p = new Parser(maxN);
  const reader = decoded.getReader();
  const onAbort = () => void reader.cancel().catch(() => {});
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      if (opts.signal?.aborted) throw new QuboError("aborted", "Parsing was cancelled.");
      let res: ReadableStreamReadResult<Uint8Array>;
      try {
        res = await reader.read();
      } catch (e) {
        if (opts.signal?.aborted) throw new QuboError("aborted", "Parsing was cancelled.");
        if (isGzip) throw new QuboError("gzip_error", `The file could not be decompressed: ${(e as Error).message}`);
        throw e;
      }
      if (res.done) break;
      p.push(res.value);
      opts.onProgress?.({ bytesIn, totalBytes, values: p.count, expectedValues: p.expected });
    }
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
  if (opts.signal?.aborted) throw new QuboError("aborted", "Parsing was cancelled.");
  return p.finish(bytesIn);
}

/** Parses the QMS comment line into identifiers. Fields not found are null. */
export function parseHeaderComment(line: string): InstanceHeader | null {
  if (!/execution block|beacon parent root|instance hash/i.test(line)) return null;
  const blk = /execution block\s+(\d+)\s*\((0x[0-9a-fA-F]{64})\)/i.exec(line);
  const root = new RegExp(`beacon parent root\\s+(${HEX32.source})`, "i").exec(line);
  const ih = new RegExp(`instance hash\\s+(${HEX32.source})`, "i").exec(line);
  return {
    executionBlockNumber: blk ? Number(blk[1]) : null,
    executionBlockHash: blk ? blk[2]!.toLowerCase() : null,
    beaconParentRoot: root ? root[1]!.toLowerCase() : null,
    instanceHash: ih ? ih[1]!.toLowerCase() : null,
    raw: line,
  };
}

// ---------------------------------------------------------------------------

const enum Phase {
  Banner,
  Header,
  Data,
}

class Parser {
  phase = Phase.Banner;
  line: number[] = [];
  lineNo = 1;
  comments: string[] = [];
  header: InstanceHeader | null = null;
  n = 0;
  expected = 0;
  tri: Float64Array = new Float64Array(0);
  count = 0;
  bytesDecoded = 0;
  min = Infinity;
  max = -Infinity;
  // current numeric token
  inTok = false;
  neg = false;
  digits = 0;
  acc = 0;

  constructor(readonly maxN: number) {}

  push(chunk: Uint8Array): void {
    this.bytesDecoded += chunk.byteLength;
    let i = 0;
    while (i < chunk.length && this.phase !== Phase.Data) {
      const b = chunk[i++]!;
      if (b === 0x0a) {
        this.endHeaderLine();
        this.lineNo++;
      } else if (b !== 0x0d) {
        if (this.line.length >= MAX_HEADER_LINE) throw new QuboError("bad_size", `Header line ${this.lineNo} is too long.`, { line: this.lineNo });
        this.line.push(b);
      }
    }
    if (i < chunk.length) this.data(chunk, i);
  }

  private endHeaderLine(): void {
    const text = String.fromCharCode(...this.line).trim();
    this.line = [];
    if (this.phase === Phase.Banner) {
      const t = text.split(/\s+/).map((s) => s.toLowerCase());
      if (t[0] !== "%%matrixmarket") throw new QuboError("bad_banner", "Not a Matrix Market file: the first line must start with %%MatrixMarket.");
      const kind = t.slice(1).join(" ");
      if (kind !== "matrix array integer symmetric")
        throw new QuboError("unsupported_format", `Unsupported Matrix Market type "${t.slice(1).join(" ")}". Expected "matrix array integer symmetric".`, { found: kind });
      this.phase = Phase.Header;
      return;
    }
    if (text === "") return;
    if (text.startsWith("%")) {
      const c = text.replace(/^%+\s?/, "");
      if (this.comments.length < MAX_COMMENTS) this.comments.push(c);
      if (!this.header) this.header = parseHeaderComment(c);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length !== 2 || !parts.every((s) => /^\d+$/.test(s)))
      throw new QuboError("bad_size", `Line ${this.lineNo}: expected "rows columns", found "${text.slice(0, 40)}".`, { line: this.lineNo });
    const rows = Number(parts[0]);
    const cols = Number(parts[1]);
    if (rows !== cols) throw new QuboError("not_square", `A symmetric matrix must be square; the file says ${rows} × ${cols}.`, { rows, cols });
    if (rows < 1) throw new QuboError("bad_size", "The matrix has no rows.", { rows });
    if (rows > this.maxN) throw new QuboError("too_large", `Dimension ${rows} exceeds the supported maximum of ${this.maxN}.`, { rows, maxN: this.maxN });
    this.n = rows;
    this.expected = storedCount(rows);
    this.tri = new Float64Array(this.expected);
    this.phase = Phase.Data;
  }

  private data(chunk: Uint8Array, start: number): void {
    const tri = this.tri;
    const expected = this.expected;
    let { inTok, neg, digits, acc, count, min, max } = this;
    for (let i = start; i < chunk.length; i++) {
      const b = chunk[i]!;
      if (b >= 0x30 && b <= 0x39) {
        const d = b - 0x30;
        if (!inTok) {
          inTok = true;
          neg = false;
          digits = 0;
          acc = 0;
        }
        if (acc > (MAX_SAFE - d) / 10)
          throw new QuboError("unsupported_coefficient_range", `Stored value ${count + 1} is outside ±(2^53 − 1); exact arithmetic is not supported for this instance.`, { index: count });
        acc = acc * 10 + d;
        digits++;
      } else if (b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09) {
        if (inTok) {
          if (digits === 0) throw new QuboError("bad_value", `Stored value ${count + 1} has a sign but no digits.`, { index: count });
          if (count >= expected) throw new QuboError("too_many_values", `More than the expected ${expected} stored values.`, { expected });
          const v = neg ? -acc : acc;
          tri[count++] = v;
          if (v < min) min = v;
          if (v > max) max = v;
          inTok = false;
        }
      } else if ((b === 0x2d || b === 0x2b) && !inTok) {
        inTok = true;
        neg = b === 0x2d;
        digits = 0;
        acc = 0;
      } else {
        const ch = String.fromCharCode(b);
        throw new QuboError("bad_value", `Stored value ${count + 1} is not an integer (found "${ch}").`, { index: count, char: ch });
      }
    }
    Object.assign(this, { inTok, neg, digits, acc, count, min, max });
  }

  finish(bytesIn: number): QuboInstance {
    if (this.phase !== Phase.Data) {
      // Flush a final header line without a trailing newline.
      if (this.line.length) this.endHeaderLine();
      if (this.phase === Phase.Banner) throw new QuboError("empty_input", "The file is empty.");
      if (this.phase === Phase.Header) throw new QuboError("bad_size", "The file ends before its size line.");
    }
    if (this.inTok) this.data(new Uint8Array([0x0a]), 0);
    if (this.count < this.expected)
      throw new QuboError("too_few_values", `Expected ${this.expected} stored values, found ${this.count}.`, { expected: this.expected, found: this.count });
    return {
      n: this.n,
      tri: this.tri,
      header: this.header,
      comments: this.comments,
      minValue: this.min,
      maxValue: this.max,
      bytesIn,
      bytesDecoded: this.bytesDecoded,
    };
  }
}

function toStream(src: InstanceSource): ReadableStream<Uint8Array> {
  if (src instanceof ReadableStream) return src;
  if (typeof Blob !== "undefined" && src instanceof Blob) return src.stream() as ReadableStream<Uint8Array>;
  const u8 = src instanceof Uint8Array ? src : new Uint8Array(src as ArrayBuffer);
  let off = 0;
  return new ReadableStream<Uint8Array>({
    pull(ctl) {
      if (off >= u8.byteLength) return ctl.close();
      const end = Math.min(off + 65536, u8.byteLength);
      ctl.enqueue(u8.subarray(off, end));
      off = end;
    },
  });
}

/** Reads the first `n` bytes without consuming them; returns them and an equivalent stream. */
async function peek(s: ReadableStream<Uint8Array>, n: number): Promise<[Uint8Array, ReadableStream<Uint8Array>]> {
  const reader = s.getReader();
  const buffered: Uint8Array[] = [];
  let len = 0;
  let done = false;
  while (len < n) {
    const r = await reader.read();
    if (r.done) {
      done = true;
      break;
    }
    buffered.push(r.value);
    len += r.value.byteLength;
  }
  const head = new Uint8Array(Math.min(len, n));
  let o = 0;
  for (const b of buffered) {
    if (o >= head.length) break;
    const take = b.subarray(0, head.length - o);
    head.set(take, o);
    o += take.length;
  }
  const out = new ReadableStream<Uint8Array>({
    start(ctl) {
      for (const b of buffered) ctl.enqueue(b);
      if (done) ctl.close();
    },
    async pull(ctl) {
      if (done) return;
      const r = await reader.read();
      if (r.done) ctl.close();
      else ctl.enqueue(r.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return [head, out];
}
