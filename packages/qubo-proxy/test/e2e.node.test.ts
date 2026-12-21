/**
 * End to end over real sockets: a fake QMS upstream (node:http) serving the
 * golden instance, the proxy behind node:http via toNodeListener, and the
 * real fetch stack (undici) in between. Raw bytes are read with http.get so
 * nothing on the client side can decompress them.
 */
import { createServer, get, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createQuboProxy } from "../src/index.js";
import { toNodeListener } from "../src/node.js";
import { fakeChain, fixture, G, sha256 } from "./helpers.js";

let upstreamServer: Server;
let proxyServer: Server;
let proxyBase = "";
let upstreamClosedEarly = 0;
let gz: Uint8Array;
let meta: Uint8Array;
let expected: Awaited<ReturnType<typeof fixture>>["expected"];

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));

beforeAll(async () => {
  ({ gz, meta, expected } = await fixture(179940));
  upstreamServer = createServer((req, res) => {
    const url = req.url ?? "";
    if (url === "/v1/blocks/179940/qubo") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(Buffer.from(meta));
    }
    const m = /^\/v1\/blocks\/(\d+)\/qubo\/instance$/.exec(url);
    if (!m) {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end('{"error":"not found"}');
    }
    const h = m[1];
    const headers: Record<string, string> = {
      "content-type": "application/gzip",
      "content-length": String(gz.byteLength),
      "content-disposition": `attachment; filename="qubo-instance-block-${h}.mtx.gz"`,
    };
    if (h === "2") headers["content-encoding"] = "gzip"; // would be silently decoded by fetch
    res.writeHead(200, headers);
    if (req.method === "HEAD") return res.end();
    // Write in 64 KB pieces with a pause, like a real network transfer; block 3 is slow.
    let o = 0;
    const delay = h === "3" ? 20 : 0;
    const step = () => {
      if (res.destroyed) return;
      if (o >= gz.byteLength) return res.end();
      res.write(Buffer.from(gz.subarray(o, o + 65536)));
      o += 65536;
      setTimeout(step, delay);
    };
    res.on("close", () => {
      if (o < gz.byteLength) upstreamClosedEarly++;
    });
    step();
  });
  const upPort = await listen(upstreamServer);
  const proxy = createQuboProxy(
    { genesisHash: G, upstreamBase: `http://127.0.0.1:${upPort}`, clientBurst: 100 },
    { chain: fakeChain() },
  );
  proxyServer = createServer(toNodeListener(proxy));
  proxyBase = `http://127.0.0.1:${await listen(proxyServer)}`;
});

afterAll(async () => {
  await new Promise((r) => proxyServer.close(r));
  await new Promise((r) => upstreamServer.close(r));
});

function rawGet(path: string): Promise<{ res: IncomingMessage; body: Uint8Array }> {
  return new Promise((resolve, reject) => {
    get(proxyBase + path, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => resolve({ res, body: new Uint8Array(Buffer.concat(parts)) }));
      res.on("error", reject);
    }).on("error", reject);
  });
}

describe("end to end over HTTP", () => {
  it("instance bytes on the wire are identical to the QMS file (SHA-256), with the approved headers", async () => {
    const { res, body } = await rawGet(`/api/qubo/${G}/179940/instance`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/gzip");
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.headers["content-length"]).toBe(String(expected.instance_bytes));
    expect(res.headers["cache-control"]).toBe("public, s-maxage=31536000, immutable, no-transform");
    expect(Object.keys(res.headers).filter((k) => k.startsWith("access-control-"))).toEqual([]);
    expect(body.byteLength).toBe(expected.instance_bytes);
    expect(await sha256(body)).toBe(expected.instance_sha256);
  });

  it("metadata is passed through byte for byte", async () => {
    const { res, body } = await rawGet(`/api/qubo/${G}/179940`);
    expect(res.statusCode).toBe(200);
    expect(Buffer.from(body).equals(Buffer.from(meta))).toBe(true);
  });

  it("an upstream that labels the file Content-Encoding: gzip is refused (fetch would have decompressed it)", async () => {
    const { res, body } = await rawGet(`/api/qubo/${G}/2/instance`);
    expect(res.statusCode).toBe(502);
    expect(JSON.parse(new TextDecoder().decode(body))).toMatchObject({ error: "upstream_invalid" });
  });

  it("HEAD over HTTP returns the size and no body", async () => {
    const r = await fetch(`${proxyBase}/api/qubo/${G}/179940/instance`, { method: "HEAD" });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-length")).toBe(String(expected.instance_bytes));
  });

  it("a client disconnect mid-download closes the upstream transfer", async () => {
    const before = upstreamClosedEarly;
    const ac = new AbortController();
    const r = await fetch(`${proxyBase}/api/qubo/${G}/3/instance`, { signal: ac.signal });
    const reader = r.body!.getReader();
    await reader.read();
    ac.abort();
    await reader.read().catch(() => {});
    for (let i = 0; i < 50 && upstreamClosedEarly === before; i++) await new Promise((x) => setTimeout(x, 20));
    expect(upstreamClosedEarly).toBe(before + 1);
  });

  it("an upstream 404 arrives as a 404 with the typed body", async () => {
    const { res, body } = await rawGet(`/api/qubo/${G}/179941`);
    expect(res.statusCode).toBe(404);
    expect(res.headers["cache-control"]).toBe("public, s-maxage=5");
    expect(JSON.parse(new TextDecoder().decode(body))).toMatchObject({ error: "not_found" });
  });
});
