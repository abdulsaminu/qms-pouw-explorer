import { genesisKey, type NetworkConfig } from "../config.js";
import { QmsDataError, type DriftHandler } from "../errors.js";
import { request, requestJson, type FetchFn, type HttpOptions } from "../http.js";
import { validate } from "../schemas/common.js";
import { quboMeta, type RawQuboMeta } from "../schemas/qubo.js";

export interface QuboClientOptions {
  fetch?: FetchFn;
  onDrift?: DriftHandler;
  retries?: number;
  timeoutMs?: number;
}

export interface InstanceDownload {
  /** gzip bytes exactly as served; pass straight to the engine's parseInstance. */
  body: ReadableStream<Uint8Array>;
  /** From Content-Length, or the proxy's x-instance-bytes when a server dropped it; drives the dynamic download size and progress. */
  contentLength: number | null;
}

/**
 * QUBO metadata and instances through this explorer's own proxy. The QMS
 * /v1 routes send no CORS headers, so the browser never calls them directly.
 * Proxy paths carry the genesis key so a testnet reset cannot serve a cached
 * instance from the old chain: {base}/{genesisHash}/{height}[/instance],
 * with the full 0x-prefixed genesis hash (see packages/qubo-proxy).
 */
export function createQuboClient(cfg: NetworkConfig, o: QuboClientOptions = {}) {
  const base = `${cfg.quboProxyBase.replace(/\/$/, "")}/${genesisKey(cfg)}`;
  const http: HttpOptions = { source: "qubo", fetch: o.fetch, retries: o.retries, timeoutMs: o.timeoutMs };
  const height = (h: number) => {
    if (!Number.isSafeInteger(h) || h < 0) throw new RangeError(`invalid block height ${h}`);
    return h;
  };

  return {
    metadataUrl: (h: number) => `${base}/${height(h)}`,
    instanceUrl: (h: number) => `${base}/${height(h)}/instance`,

    async metadata(h: number, signal?: AbortSignal): Promise<RawQuboMeta> {
      const url = `${base}/${height(h)}`;
      const meta = validate(quboMeta, await requestJson(url, "GET qubo metadata", http, { signal }), {
        source: "qubo",
        endpoint: "GET qubo metadata",
        onDrift: o.onDrift,
      });
      if (meta.block_number !== h)
        throw new QmsDataError("schema", "qubo", "GET qubo metadata", `Asked for block ${h}, received block ${meta.block_number}`);
      return meta;
    },

    /** Instance size without downloading it (HEAD). Null when the server sends no length. */
    async instanceSize(h: number, signal?: AbortSignal): Promise<number | null> {
      const res = await request(`${base}/${height(h)}/instance`, "HEAD qubo instance", http, { signal, method: "HEAD", accept: "application/gzip" });
      return lengthOf(res);
    },

    async instance(h: number, signal?: AbortSignal): Promise<InstanceDownload> {
      const res = await request(`${base}/${height(h)}/instance`, "GET qubo instance", http, { signal, accept: "application/gzip" });
      if (!res.body) throw new QmsDataError("http", "qubo", "GET qubo instance", "The instance response had no body", { status: res.status });
      // A Content-Encoding would make the browser decompress the file before the engine sees it.
      const enc = res.headers.get("content-encoding");
      if (enc && enc !== "identity")
        throw new QmsDataError("http", "qubo", "GET qubo instance", `The instance was served with Content-Encoding "${enc}"; the proxy must pass gzip bytes through unchanged`);
      return { body: res.body, contentLength: lengthOf(res) };
    },
  };
}
export type QuboClient = ReturnType<typeof createQuboClient>;

function lengthOf(res: Response): number | null {
  const v = Number(res.headers.get("content-length") ?? res.headers.get("x-instance-bytes"));
  return Number.isSafeInteger(v) && v > 0 ? v : null;
}
