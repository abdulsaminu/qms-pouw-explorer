import type { Clock, FetchFn } from "../src/index.js";

/**
 * Phase 1 samples carry annotations that were never part of a response:
 * "_"-prefixed keys ("_note", "_trimmed", "_http_status") and, in a few RPC
 * blocks, a placeholder entry such as "…(3 more trimmed)" in a long array.
 */
const TRIM_MARKER = /^…\(.*trimmed\)$/;
export function stripAnnotations<T>(v: T): T {
  if (Array.isArray(v)) return v.filter((x) => !(typeof x === "string" && TRIM_MARKER.test(x))).map(stripAnnotations) as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (!k.startsWith("_")) out[k] = stripAnnotations(x);
    return out as T;
  }
  return v;
}

export async function sample(rel: string): Promise<Record<string, unknown>> {
  const bytes = await loadFixtureBytes(`fixtures/samples/${rel}`);
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
}

/** The response body exactly as the API sent it (envelope and annotations removed). */
export async function body(rel: string): Promise<unknown> {
  const s = await sample(rel);
  if ("result" in s && "jsonrpc" in s) return stripAnnotations(s.result);
  if ("body" in s) return stripAnnotations(s.body);
  return stripAnnotations(s);
}

export async function rpcEnvelope(rel: string): Promise<{ id: number; jsonrpc: string; result: unknown }> {
  return stripAnnotations(await sample(rel)) as { id: number; jsonrpc: string; result: unknown };
}

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });

/** A fetch that answers by URL (and request body for JSON-RPC) and records calls. */
export function mockFetch(handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fn: FetchFn = async (url, init) => {
    calls.push({ url, init });
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return handler(url, init);
  };
  return Object.assign(fn, { calls });
}

/** JSON-RPC server over a method table; supports batches. */
export function rpcServer(methods: Record<string, (params: unknown[]) => unknown>) {
  return mockFetch(async (_url, init) => {
    const req = JSON.parse(String(init?.body)) as unknown;
    const one = (r: { id: number; method: string; params?: unknown[] }) => {
      const m = methods[r.method];
      if (!m) return { jsonrpc: "2.0", id: r.id, error: { code: -32601, message: `method ${r.method} not found` } };
      try {
        return { jsonrpc: "2.0", id: r.id, result: m(r.params ?? []) };
      } catch (e) {
        const err = e as { code?: number; message: string };
        return { jsonrpc: "2.0", id: r.id, error: { code: err.code ?? -32000, message: err.message } };
      }
    };
    return json(Array.isArray(req) ? req.map(one) : one(req as never));
  });
}

/** Virtual clock: sleeping advances time instantly. */
export function virtualClock(start = 0): Clock & { slept: number[] } {
  let t = start;
  const slept: number[] = [];
  return {
    slept,
    now: () => t,
    sleep: async (ms, signal) => {
      if (signal?.aborted) throw signal.reason;
      slept.push(ms);
      t += ms;
    },
  };
}
