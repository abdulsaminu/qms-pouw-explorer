import { describe, expect, it, vi } from "vitest";
import { QmsDataError, schemas, type RawQuboMeta } from "@qms-pouw/qms-data";
import { createVerifications, verificationId } from "@/lib/live/verifications";
import { verifyBlock, type VerifyDeps, type VerifyProgress, type VerifyRunner } from "@/lib/verification";

const metaOf = async (h: number): Promise<RawQuboMeta> => {
  const j = JSON.parse(new TextDecoder().decode(await loadFixtureBytes(`fixtures/qubo/${h}/meta.json`)));
  return schemas.quboMeta.parse(j);
};
const file = (h: number) => loadFixtureBytes(`fixtures/qubo/${h}/instance.mtx.gz`);

/** Serves bytes in 64 KB chunks; `after` runs once `limit` bytes are out (default: close). */
function body(bytes: Uint8Array, limit = bytes.length, after: (c: ReadableStreamDefaultController<Uint8Array>) => void = (c) => c.close(), onCancel?: () => void) {
  let at = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(c) {
        if (at >= limit) return after(c);
        const end = Math.min(limit, at + 65536);
        c.enqueue(bytes.slice(at, end));
        at = end;
      },
      cancel: () => onCancel?.(),
    },
    { highWaterMark: 0 },
  );
}
const deps = (b: () => ReadableStream<Uint8Array>, contentLength: number | null, assertNetwork: VerifyDeps["assertNetwork"] = async () => {}): VerifyDeps => ({
  assertNetwork,
  instance: async () => ({ body: b(), contentLength }),
});
/** A connection that stays open and sends nothing more. */
const never = () => new Promise<void>(() => {}) as unknown as void;
const runner =
  (d: VerifyDeps): VerifyRunner =>
  (meta, o) =>
    verifyBlock(meta, d, o);
const signal = () => new AbortController().signal;

describe("verifyBlock, with the real saved QMS matrices", () => {
  it.each([1, 179940, 179949])("block %i: recomputes the reported objective and reports progress", async (h) => {
    const [meta, bytes] = [await metaOf(h), await file(h)];
    const seen: VerifyProgress[] = [];
    const run = await verifyBlock(meta, deps(() => body(bytes), bytes.length), { signal: signal(), onProgress: (p) => seen.push(p) });
    expect(run.result.outcome).toBe("verified");
    expect(run.result.computed).toBe(BigInt(meta.objective_value));
    expect(run.bytes).toBe(bytes.length);
    expect(seen[0]!.phase).toBe("connecting");
    expect(seen.at(-1)).toEqual({ phase: "calculating", bytes: bytes.length, totalBytes: bytes.length });
    const sizes = seen.map((p) => p.bytes);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
  });

  it("off by one in the reported value: mismatch, with the exact difference", async () => {
    const [m, bytes] = [await metaOf(179940), await file(179940)];
    const meta = { ...m, objective_value: (BigInt(m.objective_value) + 1n).toString() };
    const { result } = await verifyBlock(meta, deps(() => body(bytes), bytes.length), { signal: signal() });
    expect(result).toMatchObject({ outcome: "mismatch", difference: -1n });
  });

  it("the matrix of another block: could not verify, never a match", async () => {
    const bytes = await file(1);
    const { result } = await verifyBlock(await metaOf(179940), deps(() => body(bytes), bytes.length), { signal: signal() });
    expect(result).toMatchObject({ outcome: "could_not_verify", computed: null });
  });
});

describe("verifyBlock failures", () => {
  it("corrupted file → invalid_file, and the transfer is stopped", async () => {
    const bytes = (await file(179940)).slice();
    bytes.fill(0x55, 2_000_000, 2_004_096);
    const stopped = vi.fn();
    await expect(verifyBlock(await metaOf(179940), deps(() => body(bytes, bytes.length - 1, never, stopped), bytes.length), { signal: signal() })).rejects.toMatchObject({ kind: "invalid_file" });
    expect(stopped).toHaveBeenCalled();
  });
  it("ends early without an error → interrupted, not 'invalid file'", async () => {
    const bytes = await file(179940);
    await expect(verifyBlock(await metaOf(179940), deps(() => body(bytes, 2_000_000), bytes.length), { signal: signal() })).rejects.toMatchObject({ kind: "interrupted" });
  });
  it("connection error mid-download → interrupted", async () => {
    const bytes = await file(179940);
    const d = deps(() => body(bytes, 2_000_000, (c) => c.error(new TypeError("network error"))), bytes.length);
    await expect(verifyBlock(await metaOf(179940), d, { signal: signal() })).rejects.toMatchObject({ kind: "interrupted" });
  });
  it("no data for the stall time → stalled, and the transfer is stopped", async () => {
    const bytes = await file(179940);
    const stopped = vi.fn();
    const d = deps(() => body(bytes, 1_000_000, never, stopped), bytes.length);
    await expect(verifyBlock(await metaOf(179940), d, { signal: signal(), stallMs: 60 })).rejects.toMatchObject({ kind: "stalled" });
    expect(stopped).toHaveBeenCalled();
  });
  it("cancel mid-download → cancelled, and the transfer is stopped", async () => {
    const bytes = await file(179940);
    const ac = new AbortController();
    const stopped = vi.fn();
    const p = verifyBlock(await metaOf(179940), deps(() => body(bytes, bytes.length, undefined, stopped), bytes.length), {
      signal: ac.signal,
      onProgress: (x) => x.bytes > 1_000_000 && ac.abort(),
    });
    await expect(p).rejects.toMatchObject({ kind: "cancelled" });
    expect(stopped).toHaveBeenCalled();
  });
  it("network reset is found before anything is downloaded", async () => {
    const instance = vi.fn();
    const d = { assertNetwork: async () => Promise.reject(new QmsDataError("chain_mismatch", "rpc", "genesis", "different genesis")), instance };
    await expect(verifyBlock(await metaOf(1), d, { signal: signal() })).rejects.toMatchObject({ kind: "network_reset" });
    expect(instance).not.toHaveBeenCalled();
  });
  it.each([
    ["rate_limited", "rate_limited"],
    ["not_found", "not_found"],
    ["http", "unavailable"],
    ["network", "unavailable"],
  ] as const)("service answer %s → %s", async (kind, want) => {
    const d = { assertNetwork: async () => {}, instance: async () => Promise.reject(new QmsDataError(kind, "qubo", "GET qubo instance", "x", { status: 503 })) };
    await expect(verifyBlock(await metaOf(1), d, { signal: signal() })).rejects.toMatchObject({ kind: want });
  });
});

describe("verification state", () => {
  it("keeps a result only for the exact data it was computed from", async () => {
    const [meta, bytes] = [await metaOf(179940), await file(179940)];
    const store = createVerifications(runner(deps(() => body(bytes), bytes.length)));
    await store.getState().start(meta);
    const job = store.getState().jobs[179940]!;
    expect(job).toMatchObject({ status: "done", result: { outcome: "verified" } });
    expect(job.id).not.toBe(verificationId({ ...meta, objective_value: "-1" }));
    expect(job.id).not.toBe(verificationId({ ...meta, execution_block_hash: "0x" + "0".repeat(64) }));
  });
  it("starting another block cancels the first; cancel leaves nothing behind", async () => {
    const [a, b, bytes] = [await metaOf(179940), await metaOf(179949), await file(179949)];
    const store = createVerifications(runner(deps(() => body(bytes), bytes.length)));
    const first = store.getState().start(a);
    const second = store.getState().start(b);
    await Promise.all([first, second]);
    expect(Object.keys(store.getState().jobs)).toEqual(["179949"]);
    expect(store.getState().jobs[179949]).toMatchObject({ status: "done" });
    const third = store.getState().start(a);
    store.getState().cancel();
    await third;
    expect(store.getState().jobs[179940]).toBeUndefined();
  });
  it("a reset is reported and a retry after a failure can succeed", async () => {
    const [meta, bytes] = [await metaOf(1), await file(1)];
    let reset = true;
    const onReset = vi.fn();
    const store = createVerifications(
      runner(
        deps(() => body(bytes), bytes.length, async () => {
          if (reset) throw new QmsDataError("chain_mismatch", "rpc", "genesis", "different genesis");
        }),
      ),
      onReset,
    );
    await store.getState().start(meta);
    expect(store.getState().jobs[1]).toMatchObject({ status: "failed", failure: { kind: "network_reset" } });
    expect(onReset).toHaveBeenCalledOnce();
    reset = false;
    await store.getState().start(meta);
    expect(store.getState().jobs[1]).toMatchObject({ status: "done" });
  });
});

describe("the kept matrix", () => {
  it("belongs to the exact data it came from, one at a time, and is dropped by clear", async () => {
    const [a, b] = [await metaOf(179940), await metaOf(179949)];
    const bytes: Record<number, Uint8Array> = { 179940: await file(179940), 179949: await file(179949) };
    const store = createVerifications((m, o) => verifyBlock(m, deps(() => body(bytes[m.block_number]!), null), o));
    await store.getState().start(a);
    expect(store.getState().matrix).toMatchObject({ id: verificationId(a), instance: { n: 1024 } });
    await store.getState().start(b);
    expect(store.getState().matrix!.id).toBe(verificationId(b));
    store.getState().clear();
    expect(store.getState().matrix).toBeNull();
  });
  it("is not kept when the file fails a check", async () => {
    const wrong = await file(1);
    const store = createVerifications(runner(deps(() => body(wrong), wrong.length)));
    await store.getState().start(await metaOf(179940));
    expect(store.getState().jobs[179940]).toMatchObject({ status: "done", result: { outcome: "could_not_verify" } });
    expect(store.getState().matrix).toBeNull();
  });
});
