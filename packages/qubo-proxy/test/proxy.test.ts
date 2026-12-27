import { describe, expect, it } from "vitest";
import { objective, parseInstance, parseSolution } from "../../qubo-engine/src/index.js";
import { CACHE, createQuboProxy, type ProxyEvent } from "../src/index.js";
import { clock, fakeChain, fixture, G, gzipResponse, OTHER, readAll, req, sha256, slowStream, upstream } from "./helpers.js";

const FIN = 179_940; // ≤ finalized (179,990)
const UNFIN = 179_995; // between finalized and head (180,000)

const metaRoute = (h: number) => `/api/qubo/${G}/${h}`;
const instRoute = (h: number) => `/api/qubo/${G}/${h}/instance`;

async function metaFor(h: number): Promise<string> {
  const { meta } = await fixture(179940);
  const m = JSON.parse(new TextDecoder().decode(meta)) as Record<string, unknown>;
  return JSON.stringify({ ...m, block_number: h });
}

function setup(o: { handler?: Parameters<typeof upstream>[0]; cfg?: Record<string, unknown>; now?: () => number } = {}) {
  const chain = fakeChain();
  const events: ProxyEvent[] = [];
  const up = upstream(o.handler ?? (() => new Response("unused", { status: 500 })));
  const proxy = createQuboProxy(
    { genesisHash: G, upstreamTimeoutMs: 200, upstreamRetryDelayMs: 5, queueWaitMs: 100, ...o.cfg },
    { chain, fetch: up, onEvent: (e) => events.push(e), ...(o.now ? { now: o.now } : {}) },
  );
  return { proxy, chain, up, events };
}

const noCors = (r: Response) => [...r.headers.keys()].filter((k) => k.startsWith("access-control-"));

describe("metadata route", () => {
  it("valid request: upstream JSON validated and returned byte for byte", async () => {
    const body = await metaFor(FIN);
    const { proxy, up } = setup({ handler: () => new Response(body, { headers: { "content-type": "application/json" } }) });
    const r = await proxy.handle(req(metaRoute(FIN)));
    expect(r.status).toBe(200);
    expect(await r.text()).toBe(body);
    expect(r.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(r.headers.get("cache-control")).toBe(CACHE.finalized);
    expect(r.headers.get("x-proxy-cache")).toBe("miss");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(noCors(r)).toEqual([]);
    expect(up.calls[0]!.url).toBe(`https://testnet.qmsscan.io/v1/blocks/${FIN}/qubo`);
  });

  it("cache: finalized metadata served from memory; unfinalized always refetched with a short CDN lifetime", async () => {
    const { proxy, up } = setup({ handler: async (p) => new Response(await metaFor(Number(p.split("/")[3]))) });
    await proxy.handle(req(metaRoute(FIN)));
    const hit = await proxy.handle(req(metaRoute(FIN)));
    expect(hit.headers.get("x-proxy-cache")).toBe("hit");
    expect(hit.headers.get("cache-control")).toBe(CACHE.finalized);
    expect(up.calls.length).toBe(1);

    const u1 = await proxy.handle(req(metaRoute(UNFIN)));
    const u2 = await proxy.handle(req(metaRoute(UNFIN)));
    expect(u1.headers.get("cache-control")).toBe(CACHE.unfinalized);
    expect(u2.headers.get("x-proxy-cache")).toBe("miss");
    expect(up.calls.length).toBe(3);
    expect(proxy.stats().metadataCached).toBe(1);
  });

  it("concurrent requests for one block share one upstream call", async () => {
    const body = await metaFor(FIN);
    const { proxy, up } = setup({ handler: () => new Promise((r) => setTimeout(() => r(new Response(body)), 30)) });
    const rs = await Promise.all(Array.from({ length: 5 }, () => proxy.handle(req(metaRoute(FIN)))));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await Promise.all(rs.map((r) => r.text()))).toEqual(Array(5).fill(body));
    expect(up.calls.length).toBe(1);
  });

  it("HEAD returns headers and length without a body", async () => {
    const body = await metaFor(FIN);
    const { proxy } = setup({ handler: () => new Response(body) });
    const r = await proxy.handle(req(metaRoute(FIN), { method: "HEAD" }));
    expect(r.status).toBe(200);
    expect(Number(r.headers.get("content-length"))).toBe(new TextEncoder().encode(body).byteLength);
    expect((await readAll(r)).byteLength).toBe(0);
  });

  it("rejects upstream JSON that fails the schema or answers for another block", async () => {
    const good = JSON.parse(await metaFor(FIN)) as Record<string, unknown>;
    const { proxy } = setup({
      handler: (p) => (p.includes("/1/") ? new Response(JSON.stringify({ ...good, solution: "2" })) : p.includes("/2/") ? new Response(JSON.stringify(good)) : new Response("<html>")),
    });
    for (const h of [1, 2, 3]) {
      const r = await proxy.handle(req(metaRoute(h)));
      expect(r.status).toBe(502);
      expect(((await r.json()) as { error: string }).error).toBe("upstream_invalid");
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
  });
});

describe("instance route", () => {
  it("streams the gzip bytes unchanged: same SHA-256, parseable, exact objective", async () => {
    const { gz, expected, meta } = await fixture(179940);
    const { proxy, up, events } = setup({ handler: () => gzipResponse(slowStream(gz, 65536), gz.byteLength) });
    const r = await proxy.handle(req(instRoute(FIN)));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/gzip");
    expect(r.headers.get("content-encoding")).toBeNull();
    expect(r.headers.get("content-length")).toBe(String(gz.byteLength));
    expect(r.headers.get("x-instance-bytes")).toBe(String(gz.byteLength));
    expect(r.headers.get("content-disposition")).toBe('attachment; filename="qubo-instance-block-179940.mtx.gz"');
    expect(r.headers.get("cache-control")).toBe(CACHE.finalized);
    expect(noCors(r)).toEqual([]);
    expect(up.calls[0]!.headers.get("accept-encoding")).toBe("identity");

    const bytes = await readAll(r);
    expect(bytes.byteLength).toBe(expected.instance_bytes);
    expect(await sha256(bytes)).toBe(expected.instance_sha256);
    const inst = await parseInstance(bytes);
    const m = JSON.parse(new TextDecoder().decode(meta)) as { solution: string };
    expect(objective(inst, parseSolution(m.solution, 1024))).toBe(BigInt(expected.expected_objective));
    expect(events.at(-1)).toMatchObject({ route: "instance", status: 200, bytes: gz.byteLength });
    expect(proxy.stats().instanceSlotsInUse).toBe(0);
  });

  it("HEAD forwards HEAD upstream and returns the size without a body", async () => {
    const { gz } = await fixture(179940);
    const { proxy, up } = setup({ handler: () => gzipResponse(null, gz.byteLength) });
    const r = await proxy.handle(req(instRoute(FIN), { method: "HEAD" }));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-length")).toBe(String(gz.byteLength));
    expect((await readAll(r)).byteLength).toBe(0);
    expect(up.calls[0]!.method).toBe("HEAD");
    expect(proxy.stats().instanceSlotsInUse).toBe(0);
  });

  it("unfinalized instance gets the short cache lifetime", async () => {
    const { gz } = await fixture(179940);
    const { proxy } = setup({ handler: () => gzipResponse(gz, gz.byteLength) });
    const r = await proxy.handle(req(instRoute(UNFIN)));
    expect(r.headers.get("cache-control")).toBe(CACHE.unfinalized);
    await readAll(r);
  });

  it("refuses an upstream Content-Encoding, a non-gzip body or a wrong content type", async () => {
    const { gz } = await fixture(179940);
    const { proxy } = setup({
      handler: (p) =>
        p.includes("/1/")
          ? gzipResponse(gz, gz.byteLength, { "content-encoding": "gzip" })
          : p.includes("/2/")
            ? gzipResponse(new TextEncoder().encode("%%MatrixMarket matrix"), 21)
            : new Response("<html>", { headers: { "content-type": "text/html" } }),
    });
    for (const h of [1, 2, 3]) {
      const r = await proxy.handle(req(instRoute(h)));
      expect(r.status).toBe(502);
      expect(((await r.json()) as { error: string }).error).toBe("upstream_invalid");
    }
    expect(proxy.stats().instanceSlotsInUse).toBe(0);
  });

  it("a truncated upstream body errors the stream instead of ending silently", async () => {
    const { gz } = await fixture(179940);
    const { proxy } = setup({ handler: () => gzipResponse(gz.slice(0, 100_000), gz.byteLength) });
    const r = await proxy.handle(req(instRoute(FIN)));
    expect(r.status).toBe(200);
    await expect(readAll(r)).rejects.toThrow(/truncated/);
    expect(proxy.stats().instanceSlotsInUse).toBe(0);
  });

  it("replaces an unexpected upstream filename with the canonical one", async () => {
    const { gz } = await fixture(179940);
    const { proxy } = setup({ handler: () => gzipResponse(gz, gz.byteLength, { "content-disposition": 'attachment; filename="../../evil.sh"' }) });
    const r = await proxy.handle(req(instRoute(FIN)));
    expect(r.headers.get("content-disposition")).toBe(`attachment; filename="qubo-instance-block-${FIN}.mtx.gz"`);
    await readAll(r);
  });
});

describe("network identifier", () => {
  it("a different genesis hash is 409 network_mismatch and names the live one", async () => {
    const { proxy, up } = setup();
    const r = await proxy.handle(req(`/api/qubo/${OTHER}/${FIN}`));
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: "network_mismatch", expected: G });
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(up.calls.length).toBe(0);
  });

  it("malformed, shortened or upper-case identifiers are 400 invalid_network", async () => {
    const { proxy } = setup();
    for (const g of ["d6cc3645", G.slice(0, 10), G.toUpperCase().replace("0X", "0x"), G + "00", "0x" + "zz".repeat(32)]) {
      const r = await proxy.handle(req(`/api/qubo/${g}/${FIN}`));
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error: string }).error).toBe("invalid_network");
    }
  });

  it("refuses everything when the live genesis differs from the configured one (network reset)", async () => {
    const { proxy, chain, up } = setup();
    chain.set({ genesis: OTHER });
    const r = await proxy.handle(req(metaRoute(FIN)));
    expect(r.status).toBe(503);
    expect(((await r.json()) as { error: string }).error).toBe("network_reset");
    const r2 = await proxy.handle(req(`/api/qubo/${OTHER}/${FIN}`));
    expect(r2.status).toBe(503);
    expect(up.calls.length).toBe(0);
  });

  it("RPC unreachable with nothing cached: 503 chain_unavailable", async () => {
    const { proxy, chain } = setup();
    chain.set({ fail: true });
    const r = await proxy.handle(req(metaRoute(FIN)));
    expect(r.status).toBe(503);
    expect(((await r.json()) as { error: string }).error).toBe("chain_unavailable");
    expect(r.headers.get("retry-after")).toBe("5");
  });
});

describe("block heights", () => {
  it("non-canonical or non-integer heights are 400 invalid_height", async () => {
    const { proxy, up } = setup();
    for (const h of ["-1", "01", "1.5", "1e3", "abc", "", "99999999999999999", "0x10"]) {
      const r = await proxy.handle(req(`/api/qubo/${G}/${h}`));
      expect(r.status, h).toBe(400);
      expect(((await r.json()) as { error: string }).error).toBe("invalid_height");
    }
    expect(up.calls.length).toBe(0);
  });

  it("head + 10 is allowed; head + 11 is 400 height_out_of_range", async () => {
    const body = (h: number) => metaFor(h);
    const { proxy } = setup({ handler: async (p) => new Response(await body(Number(p.split("/")[3]))) });
    expect((await proxy.handle(req(metaRoute(180_010)))).status).toBe(200);
    const r = await proxy.handle(req(metaRoute(180_011)));
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ error: "height_out_of_range", head: 180_000 });
  });

  it("height 0 is a valid height", async () => {
    const { proxy } = setup({ handler: () => new Response("x", { status: 404 }) });
    expect((await proxy.handle(req(metaRoute(0)))).status).toBe(404);
  });
});

describe("upstream failures", () => {
  it("404 → 404 not_found, cached for 5 s, no retry", async () => {
    const { proxy, up } = setup({ handler: () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 }) });
    for (const path of [metaRoute(FIN), instRoute(FIN)]) {
      const r = await proxy.handle(req(path));
      expect(r.status).toBe(404);
      expect(await r.json()).toMatchObject({ error: "not_found" });
      expect(r.headers.get("cache-control")).toBe(CACHE.notFound);
    }
    expect(up.calls.length).toBe(2);
    expect(proxy.stats().instanceSlotsInUse).toBe(0);
  });

  it("429 → 503 upstream_rate_limited with a bounded Retry-After, no retry", async () => {
    const { proxy, up } = setup({ handler: () => new Response("slow down", { status: 429, headers: { "x-ratelimit-reset": "48618" } }) });
    const r = await proxy.handle(req(metaRoute(FIN)));
    expect(r.status).toBe(503);
    expect(((await r.json()) as { error: string }).error).toBe("upstream_rate_limited");
    expect(r.headers.get("retry-after")).toBe("49");
    expect(up.calls.length).toBe(1);
    const { proxy: p2 } = setup({ handler: () => new Response("", { status: 429, headers: { "x-ratelimit-reset": "999999999" } }) });
    expect((await p2.handle(req(instRoute(FIN)))).headers.get("retry-after")).toBe("60");
  });

  it("5xx is retried once, then 502 upstream_error", async () => {
    const { proxy, up } = setup({ handler: () => new Response("boom", { status: 503 }) });
    const r = await proxy.handle(req(metaRoute(FIN)));
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({ error: "upstream_error", upstreamStatus: 503 });
    expect(up.calls.length).toBe(2);
  });

  it("a 5xx followed by success returns the success", async () => {
    const { gz } = await fixture(179940);
    let n = 0;
    const { proxy, up } = setup({ handler: () => (++n === 1 ? new Response("", { status: 500 }) : gzipResponse(gz, gz.byteLength)) });
    const r = await proxy.handle(req(instRoute(FIN)));
    expect(r.status).toBe(200);
    expect(await sha256(await readAll(r))).toBe((await fixture(179940)).expected.instance_sha256);
    expect(up.calls.length).toBe(2);
  });

  it("network failure → 502 upstream_unreachable after one retry", async () => {
    const { proxy, up } = setup({ handler: () => Promise.reject(new TypeError("fetch failed")) });
    const r = await proxy.handle(req(metaRoute(FIN)));
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toBe("upstream_unreachable");
    expect(up.calls.length).toBe(2);
  });

  it("other 4xx → 502 without retry", async () => {
    const { proxy, up } = setup({ handler: () => new Response("", { status: 403 }) });
    expect((await proxy.handle(req(metaRoute(FIN)))).status).toBe(502);
    expect(up.calls.length).toBe(1);
  });
});

describe("timeout and cancellation", () => {
  it("an upstream that never answers → 504 upstream_timeout after the timeout (and one retry)", async () => {
    const { proxy, up } = setup({ handler: () => new Promise<Response>(() => {}), cfg: { upstreamTimeoutMs: 40 } });
    const t0 = Date.now();
    const r = await proxy.handle(req(instRoute(FIN)));
    expect(r.status).toBe(504);
    expect(((await r.json()) as { error: string }).error).toBe("upstream_timeout");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(80);
    expect(up.calls.length).toBe(2);
    expect(proxy.stats().instanceSlotsInUse).toBe(0);
  });

  it("a stalled instance body is aborted by the body timeout and the slot is freed", async () => {
    const stalled = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([0x1f, 0x8b, 8, 0])); } });
    const { proxy } = setup({ handler: () => gzipResponse(stalled, 10_000), cfg: { bodyTimeoutMs: 60 } });
    const r = await proxy.handle(req(instRoute(FIN)));
    expect(r.status).toBe(200);
    await expect(readAll(r)).rejects.toThrow(/exceeded 60 ms/);
    expect(proxy.stats().instanceSlotsInUse).toBe(0);
  });

  it("client cancelling mid-download cancels the upstream transfer and frees the slot", async () => {
    const { gz } = await fixture(179940);
    const state = { cancelled: false };
    const { proxy } = setup({ handler: () => gzipResponse(slowStream(gz, 16384, 5, state), gz.byteLength) });
    const r = await proxy.handle(req(instRoute(FIN)));
    const reader = r.body!.getReader();
    await reader.read();
    await reader.read();
    expect(proxy.stats().instanceSlotsInUse).toBe(1);
    await reader.cancel("user pressed Cancel");
    expect(state.cancelled).toBe(true);
    expect(proxy.stats().instanceSlotsInUse).toBe(0);
  });

  it("client aborting before upstream answers stops the upstream request", async () => {
    let seen: AbortSignal | undefined;
    const { proxy } = setup({ handler: (_p, init) => ((seen = init?.signal ?? undefined), new Promise<Response>(() => {})), cfg: { upstreamTimeoutMs: 5_000 } });
    const ac = new AbortController();
    const p = proxy.handle(req(instRoute(FIN), { signal: ac.signal }));
    await new Promise((r) => setTimeout(r, 20));
    ac.abort();
    const r = await p;
    expect(r.status).toBe(499);
    expect(seen?.aborted).toBe(true);
    expect(proxy.stats().instanceSlotsInUse).toBe(0);
  });
});

describe("concurrency and rate limits", () => {
  it("at most 4 instance downloads at once; the 5th queues and proceeds when one finishes", async () => {
    const { gz } = await fixture(179940);
    let inflight = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const { proxy } = setup({
      cfg: { queueWaitMs: 2_000 },
      handler: () =>
        new Promise<Response>((resolve) => {
          inflight++;
          peak = Math.max(peak, inflight);
          gates.push(() => {
            inflight--;
            resolve(gzipResponse(gz, gz.byteLength));
          });
        }),
    });
    const ps = Array.from({ length: 5 }, (_, i) => proxy.handle(req(instRoute(FIN), { ip: `10.0.0.${i}` })));
    await new Promise((r) => setTimeout(r, 30));
    expect(peak).toBe(4);
    expect(proxy.stats()).toMatchObject({ instanceSlotsInUse: 4, instanceQueue: 1 });
    gates.shift()!();
    const first = await Promise.race(ps);
    await readAll(first); // finishing a download frees its slot for the queued one
    await new Promise((r) => setTimeout(r, 30));
    expect(gates.length).toBe(4);
    while (gates.length) gates.shift()!();
    const rs = await Promise.all(ps);
    expect(rs.every((r) => r.status === 200)).toBe(true);
    await Promise.all(rs.filter((r) => !r.bodyUsed).map((r) => r.body?.cancel()));
    expect(peak).toBe(4);
  });

  it("queue wait exceeded → 503 busy with Retry-After", async () => {
    const { proxy } = setup({ cfg: { queueWaitMs: 30, maxConcurrentInstances: 1 }, handler: () => new Promise<Response>(() => {}) });
    void proxy.handle(req(instRoute(FIN)));
    await new Promise((r) => setTimeout(r, 5));
    const r = await proxy.handle(req(instRoute(FIN)));
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: "busy" });
    expect(r.headers.get("retry-after")).toBe("2");
  });

  it("queue full → 503 busy immediately", async () => {
    const { proxy } = setup({ cfg: { maxConcurrentInstances: 1, maxQueue: 1, queueWaitMs: 5_000 }, handler: () => new Promise<Response>(() => {}) });
    void proxy.handle(req(instRoute(FIN)));
    await new Promise((r) => setTimeout(r, 5));
    void proxy.handle(req(instRoute(FIN)));
    const t0 = Date.now();
    const r = await proxy.handle(req(instRoute(FIN)));
    expect(r.status).toBe(503);
    expect(Date.now() - t0).toBeLessThan(100);
  });

  it("per-client limit: burst then 429 with Retry-After; other clients unaffected; refills over time", async () => {
    const c = clock();
    const { proxy } = setup({ now: c.now, cfg: { clientBurst: 3, clientRatePerMinute: 60 }, handler: async () => new Response(await metaFor(FIN)) });
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await proxy.handle(req(metaRoute(FIN), { ip: "203.0.113.7" }))).status);
    expect(codes).toEqual([200, 200, 200, 429]);
    const limited = await proxy.handle(req(metaRoute(FIN), { ip: "203.0.113.7" }));
    expect(await limited.json()).toMatchObject({ error: "rate_limited" });
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect((await proxy.handle(req(metaRoute(FIN), { ip: "198.51.100.1" }))).status).toBe(200);
    c.advance(1_000);
    expect((await proxy.handle(req(metaRoute(FIN), { ip: "203.0.113.7" }))).status).toBe(200);
  });

  it("only the first x-forwarded-for address counts; the platform's client IP wins", async () => {
    const { proxy } = setup({ cfg: { clientBurst: 1 }, handler: async () => new Response(await metaFor(FIN)) });
    expect((await proxy.handle(req(metaRoute(FIN), { headers: { "x-forwarded-for": "1.1.1.1, 9.9.9.9" } }))).status).toBe(200);
    expect((await proxy.handle(req(metaRoute(FIN), { headers: { "x-forwarded-for": "1.1.1.1, 8.8.8.8" } }))).status).toBe(429);
    expect((await proxy.handle(req(metaRoute(FIN), { headers: { "x-forwarded-for": "1.1.1.1" } }), { clientIp: "2.2.2.2" })).status).toBe(200);
  });

  it("upstream budget: beyond it, requests get 503 busy instead of reaching QMS", async () => {
    const c = clock();
    const { proxy, up } = setup({
      now: c.now,
      cfg: { upstreamRatePerSecond: 1, upstreamBurst: 2, upstreamTokenWaitMs: 0, clientBurst: 100 },
      handler: async (p) => new Response(await metaFor(Number(p.split("/")[3]))),
    });
    const codes = [];
    for (const h of [UNFIN, UNFIN - 1, UNFIN - 2]) codes.push((await proxy.handle(req(metaRoute(h)))).status);
    expect(codes).toEqual([200, 200, 503]);
    expect(up.calls.length).toBe(2);
  });

  it("head, finalized and genesis are read at most once per cache lifetime", async () => {
    const c = clock();
    const { proxy, chain } = setup({ now: c.now, cfg: { clientBurst: 100 }, handler: async (p) => new Response(await metaFor(Number(p.split("/")[3]))) });
    for (let i = 0; i < 5; i++) await proxy.handle(req(metaRoute(UNFIN)));
    expect(chain.calls).toEqual({ head: 1, finalized: 1, genesis: 1 });
    c.advance(10_001);
    await proxy.handle(req(metaRoute(UNFIN)));
    expect(chain.calls).toMatchObject({ head: 2, finalized: 2, genesis: 1 });
  });

  it("if the RPC fails, a recent head and genesis are still used (within 5 minutes)", async () => {
    const c = clock();
    const { proxy, chain } = setup({ now: c.now, cfg: { clientBurst: 100 }, handler: async (p) => new Response(await metaFor(Number(p.split("/")[3]))) });
    await proxy.handle(req(metaRoute(FIN)));
    chain.set({ fail: true });
    c.advance(60_000);
    expect((await proxy.handle(req(metaRoute(UNFIN)))).status).toBe(200);
    c.advance(300_000);
    expect((await proxy.handle(req(metaRoute(UNFIN)))).status).toBe(503);
  });
});

describe("routing and headers", () => {
  it("unknown routes 404, other methods 405 with Allow, query strings 400", async () => {
    const { proxy } = setup();
    const r1 = await proxy.handle(req(`/api/qubo/${G}/${FIN}/summary`));
    expect([r1.status, ((await r1.json()) as { error: string }).error]).toEqual([404, "no_route"]);
    expect((await proxy.handle(req(`/api/other`))).status).toBe(404);
    const r2 = await proxy.handle(req(metaRoute(FIN), { method: "POST", body: "x" }));
    expect(r2.status).toBe(405);
    expect(r2.headers.get("allow")).toBe("GET, HEAD");
    const r3 = await proxy.handle(req(`${metaRoute(FIN)}?cache=bust`));
    expect([r3.status, ((await r3.json()) as { error: string }).error]).toEqual([400, "unexpected_query"]);
  });

  it("every response, success or error, carries nosniff, no CORS and no Content-Encoding", async () => {
    const { gz } = await fixture(179940);
    const { proxy } = setup({ cfg: { clientBurst: 100 }, handler: (p) => (p.endsWith("instance") ? gzipResponse(gz, gz.byteLength) : new Response("", { status: 404 })) });
    const rs = [
      await proxy.handle(req(instRoute(FIN))),
      await proxy.handle(req(metaRoute(FIN))),
      await proxy.handle(req(`/api/qubo/${OTHER}/1`)),
      await proxy.handle(req(`/api/qubo/${G}/x`)),
      await proxy.handle(req(metaRoute(FIN), { method: "DELETE" })),
    ];
    for (const r of rs) {
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(noCors(r)).toEqual([]);
      expect(r.headers.get("content-encoding")).toBeNull();
      expect(r.headers.get("cache-control")).not.toBeNull();
      await r.body?.cancel();
    }
  });
});
