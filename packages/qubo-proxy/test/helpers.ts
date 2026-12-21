import type { ChainSource } from "../src/index.js";

export const G = "0xd6cc3645464c52b28689279443579352b41211474f0ed14b1fb9115b341cc8dc";
export const OTHER = "0x" + "ab".repeat(32);

export async function fixture(block: number) {
  const meta = await loadFixtureBytes(`fixtures/qubo/${block}/meta.json`);
  const gz = await loadFixtureBytes(`fixtures/qubo/${block}/instance.mtx.gz`);
  const expected = JSON.parse(new TextDecoder().decode(await loadFixtureBytes(`fixtures/qubo/${block}/expected.json`))) as {
    instance_sha256: string;
    instance_bytes: number;
    expected_objective: string;
  };
  return { meta, gz, expected };
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A stream of `bytes` in chunks, optionally slowed, that records cancellation. */
export function slowStream(bytes: Uint8Array, chunk = 65536, delayMs = 0, state: { cancelled: boolean } = { cancelled: false }) {
  let o = 0;
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (o >= bytes.length) return c.close();
      c.enqueue(bytes.slice(o, o + chunk));
      o += chunk;
    },
    cancel() {
      state.cancelled = true;
    },
  });
}

export interface FakeChain extends ChainSource {
  calls: { head: number; finalized: number; genesis: number };
  set(v: Partial<{ head: number; finalized: number; genesis: string; fail: boolean }>): void;
}

export function fakeChain(init: { head?: number; finalized?: number; genesis?: string } = {}): FakeChain {
  const s = { head: init.head ?? 180_000, finalized: init.finalized ?? 179_990, genesis: init.genesis ?? G, fail: false };
  const calls = { head: 0, finalized: 0, genesis: 0 };
  const guard = () => {
    if (s.fail) throw new Error("rpc down");
  };
  return {
    calls,
    set: (v) => Object.assign(s, v),
    head: async () => (calls.head++, guard(), s.head),
    finalized: async () => (calls.finalized++, guard(), s.finalized),
    genesis: async () => (calls.genesis++, guard(), s.genesis),
  };
}

type Handler = (path: string, init: RequestInit | undefined) => Response | Promise<Response>;

/** Fake upstream fetch that records every call. */
export function upstream(handler: Handler) {
  const calls: { url: string; method: string; headers: Headers }[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers) });
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    const path = new URL(url).pathname;
    return new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      Promise.resolve(handler(path, init)).then(resolve, reject);
    });
  }) as typeof fetch;
  return Object.assign(fn, { calls });
}

export const gzipResponse = (body: BodyInit | Uint8Array | null, len: number | null, extra: Record<string, string> = {}) =>
  new Response(body as BodyInit | null, {
    status: 200,
    headers: {
      "content-type": "application/gzip",
      ...(len != null ? { "content-length": String(len) } : {}),
      "content-disposition": 'attachment; filename="qubo-instance-block-179940.mtx.gz"',
      ...extra,
    },
  });

export const req = (path: string, init: RequestInit & { ip?: string } = {}) => {
  const { ip, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (ip) headers.set("x-forwarded-for", ip);
  return new Request(`https://explorer.example${path}`, { ...rest, headers });
};

export const readAll = async (r: Response) => new Uint8Array(await r.arrayBuffer());

/** Mutable clock for limiter tests. */
export function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}
