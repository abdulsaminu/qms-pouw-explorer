import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { QuboProxy } from "./handler.js";

/**
 * Adapts the proxy to Node's http server (local development and end-to-end
 * tests). Bytes are written exactly as the handler produces them; nothing is
 * compressed. A client disconnect aborts the request, which cancels the
 * upstream transfer.
 */
export function toNodeListener(proxy: QuboProxy, opts: { origin?: string } = {}) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const ac = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) ac.abort(new DOMException("client closed", "AbortError"));
    });
    const origin = opts.origin ?? `http://${req.headers.host ?? "localhost"}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    const request = new Request(new URL(req.url ?? "/", origin), { method: req.method ?? "GET", headers, signal: ac.signal });
    proxy
      .handle(request, { clientIp: req.socket.remoteAddress ?? "unknown" })
      .then((r) => {
        res.statusCode = r.status;
        r.headers.forEach((v, k) => res.setHeader(k, v));
        if (!r.body) return res.end();
        const body = Readable.fromWeb(r.body as import("node:stream/web").ReadableStream<Uint8Array>);
        body.on("error", () => res.destroy());
        res.on("close", () => body.destroy());
        body.pipe(res);
      })
      .catch(() => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.setHeader("cache-control", "no-store");
          res.end(JSON.stringify({ error: "internal", message: "Unexpected proxy error." }));
        } else res.destroy();
      });
  };
}
