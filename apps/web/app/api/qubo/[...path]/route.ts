import { configFromEnv, createQuboProxy, rpcChainSource, routeHandlers } from "@qms-pouw/qubo-proxy";

/**
 * Thin Next.js wrapper around the standalone QUBO proxy (Step 3 decision 1).
 * Node runtime: the proxy streams gzip bytes unchanged and keeps its limits
 * and caches in process memory.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const proxy = createQuboProxy(configFromEnv(process.env), { chain: rpcChainSource(process.env.QMS_RPC_URL) });
export const { GET, HEAD } = routeHandlers(proxy);
