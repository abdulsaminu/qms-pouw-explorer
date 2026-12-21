import { instanceFromDense, type QuboInstance } from "../src/index.js";

/** Reference: dense xᵀQx over the full matrix, all in BigInt. Independent of the engine's index mapping. */
export function denseObjective(q: readonly (readonly number[])[], bits: readonly number[]): bigint {
  let s = 0n;
  for (let i = 0; i < q.length; i++) {
    if (!bits[i]) continue;
    for (let j = 0; j < q.length; j++) if (bits[j]) s += BigInt(q[i]![j]!);
  }
  return s;
}

/** Writes a full symmetric matrix as a Matrix Market `array integer symmetric` file. */
export function toMatrixMarket(q: readonly (readonly number[])[], comment?: string, eol = "\n"): string {
  const n = q.length;
  const lines = ["%%MatrixMarket matrix array integer symmetric"];
  if (comment) lines.push(`% ${comment}`);
  lines.push(`${n} ${n}`);
  for (let j = 0; j < n; j++) for (let i = j; i < n; i++) lines.push(String(q[i]![j]));
  return lines.join(eol) + eol;
}

export const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

export async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("gzip");
  const out = new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(cs));
  return new Uint8Array(await out.arrayBuffer());
}

/** Splits bytes into a stream of fixed-size chunks (to exercise chunk boundaries). */
export function chunked(bytes: Uint8Array, size: number): ReadableStream<Uint8Array> {
  let o = 0;
  return new ReadableStream({
    pull(c) {
      if (o >= bytes.length) return c.close();
      c.enqueue(bytes.slice(o, o + size));
      o += size;
    },
  });
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

export const dense = (rows: number[][]): QuboInstance => instanceFromDense(rows);

export const HEX = (c: string) => "0x" + c.repeat(64);
