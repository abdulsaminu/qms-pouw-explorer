import { isQuboError, parseInstance, verify, verifyInputFromApi, type QuboInstance, type VerificationResult } from "@qms-pouw/qubo-engine";
import { isQmsDataError, type InstanceDownload, type RawQuboMeta } from "@qms-pouw/qms-data";

/**
 * In-browser verification of one block's published QUBO objective:
 * download the matrix, parse it, recompute xᵀQx exactly, compare.
 *
 * This file is the flow only (no React, no store). In the app it runs in a
 * background worker (verify.worker.ts), so a slow phone keeps scrolling and
 * the Cancel button keeps working; in tests it runs in Node.
 * The arithmetic and the outcome come from the engine and are not changed here.
 */

/** No bytes for this long means the download has stalled (the HTTP client's own timeout ends at the headers). */
export const STALL_MS = 20_000;

export interface VerifyProgress {
  phase: "connecting" | "downloading" | "calculating";
  /** Compressed bytes received. */
  bytes: number;
  /** Null when the server does not say. */
  totalBytes: number | null;
}

export type VerifyFailureKind = "cancelled" | "stalled" | "interrupted" | "rate_limited" | "not_found" | "network_reset" | "unavailable" | "invalid_file" | "unexpected";

/** Why no result could be produced. A completed check that disagrees is a result, not a failure. */
export class VerifyFailure extends Error {
  override readonly name = "VerifyFailure";
  constructor(
    readonly kind: VerifyFailureKind,
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message);
  }
}

export interface VerifyDeps {
  /** Throws QmsDataError("chain_mismatch") when the live genesis is not the configured one. */
  assertNetwork(): Promise<void>;
  instance(height: number, signal: AbortSignal): Promise<InstanceDownload>;
}

export interface VerifyOptions {
  signal: AbortSignal;
  onProgress?: (p: VerifyProgress) => void;
  stallMs?: number;
}

export interface VerifyRun {
  result: VerificationResult;
  instance: QuboInstance;
  bytes: number;
}

export type VerifyRunner = (meta: RawQuboMeta, o: VerifyOptions) => Promise<VerifyRun>;

export async function verifyBlock(meta: RawQuboMeta, deps: VerifyDeps, o: VerifyOptions): Promise<VerifyRun> {
  const { signal } = o;
  const stallMs = o.stallMs ?? STALL_MS;
  const report = (phase: VerifyProgress["phase"], bytes: number, totalBytes: number | null) => o.onProgress?.({ phase, bytes, totalBytes });
  // The parser reports any source error as a decompression error; the first cause is kept here.
  let sourceFailure: VerifyFailure | null = null;
  let bytes = 0;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    if (signal.aborted) throw cancelled();
    report("connecting", 0, null);
    await orAbort(deps.assertNetwork(), signal);
    const { body, contentLength } = await deps.instance(meta.block_number, signal);

    const src = (reader = body.getReader());
    const guarded = new ReadableStream<Uint8Array>(
      {
        async pull(ctl) {
          try {
            const r = await withStall(src.read(), stallMs, signal);
            if (r.done) {
              if (contentLength != null && bytes < contentLength) throw new VerifyFailure("interrupted", `The download ended early: ${bytes} of ${contentLength} bytes.`);
              ctl.close();
              return;
            }
            bytes += r.value.byteLength;
            report("downloading", bytes, contentLength);
            ctl.enqueue(r.value);
          } catch (e) {
            sourceFailure ??= e instanceof VerifyFailure ? e : new VerifyFailure("interrupted", "The download was interrupted.", e);
            ctl.error(sourceFailure);
          }
        },
        cancel: (reason) => src.cancel(reason),
      },
      { highWaterMark: 0 },
    );
    report("downloading", 0, contentLength);
    const instance = await parseInstance(guarded, { signal, ...(contentLength != null ? { totalBytes: contentLength } : {}) });
    report("calculating", bytes, contentLength);
    return { result: verify(instance, verifyInputFromApi(meta)), instance, bytes };
  } catch (e) {
    // Stop the transfer at once: an abandoned body would hold one of the proxy's download slots.
    void (reader as ReadableStreamDefaultReader<Uint8Array> | null)?.cancel().catch(() => {});
    throw signal.aborted ? cancelled() : (sourceFailure ?? toFailure(e));
  }
}

export const cancelled = () => new VerifyFailure("cancelled", "Cancelled.");

export function toFailure(e: unknown): VerifyFailure {
  if (e instanceof VerifyFailure) return e;
  if (isQuboError(e)) return new VerifyFailure(e.code === "aborted" ? "cancelled" : "invalid_file", e.message, e);
  if (isQmsDataError(e)) {
    switch (e.kind) {
      case "aborted":
        return cancelled();
      case "chain_mismatch":
        return new VerifyFailure("network_reset", "The network has a different genesis block than this explorer is configured for.", e);
      case "rate_limited":
        return new VerifyFailure("rate_limited", "Too many requests just now. Wait a minute, then try again.", e);
      case "not_found":
        return new VerifyFailure("not_found", "The QUBO service has no matrix for this block.", e);
      default:
        return new VerifyFailure("unavailable", e.source === "rpc" ? "The network could not be confirmed: RPC is not responding." : "The QUBO service is busy or not responding.", e);
    }
  }
  return new VerifyFailure("unexpected", e instanceof Error ? e.message : "Unexpected error.", e);
}

export function orAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(cancelled());
    const on = () => reject(cancelled());
    signal.addEventListener("abort", on, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", on));
  });
}

async function withStall<T>(p: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stall = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new VerifyFailure("stalled", `No data arrived for ${Math.round(ms / 1000)} seconds.`)), ms);
  });
  try {
    return await orAbort(Promise.race([p, stall]), signal);
  } finally {
    clearTimeout(timer);
  }
}
