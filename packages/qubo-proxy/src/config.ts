import { QMS_TESTNET_2 } from "@qms-pouw/qms-data";

export interface ProxyConfig {
  /** Expected genesis hash (full, 0x-prefixed). The live RPC genesis must equal it. */
  genesisHash: string;
  /** QMS QUBO service origin, e.g. https://testnet.qmsscan.io (routes under /v1). */
  upstreamBase: string;
  /** Mount point of the proxy routes. */
  routePrefix: string;

  /** Upstream response-headers timeout. Approved: 15 s. */
  upstreamTimeoutMs: number;
  /** Upper bound for streaming one instance body. */
  bodyTimeoutMs: number;
  /** Retries after the first upstream attempt, for network errors and 5xx. Approved: 1. */
  upstreamRetries: number;
  upstreamRetryDelayMs: number;

  /** Heights above head + this are rejected (400). Approved: 10. */
  futureHeightSlack: number;
  /** Cache lifetime of the RPC head and finalized heights. Approved: 10 s. */
  chainCacheMs: number;
  /** A stale head may still bound heights for this long if the RPC is down. */
  chainStaleMs: number;
  /** Cache lifetime of the live genesis hash. */
  genesisCacheMs: number;

  /** Concurrent upstream instance fetches per process. Approved: 4. */
  maxConcurrentInstances: number;
  /** How long a request may wait for a slot, and how many may wait. */
  queueWaitMs: number;
  maxQueue: number;

  /**
   * Budget for all calls to the QMS QUBO service from this process.
   * Provisional (Step 3 review): 1 req/s, burst 5, to be revisited with real traffic.
   */
  upstreamRatePerSecond: number;
  upstreamBurst: number;
  /** Longest wait for an upstream token before answering 503. */
  upstreamTokenWaitMs: number;

  /** Per-client limit on our routes (best effort per process; the edge firewall rule is the main control). */
  clientRatePerMinute: number;
  clientBurst: number;
  /** Distinct clients tracked at once (least recently seen are dropped). */
  maxTrackedClients: number;
  /** Read the client address from x-forwarded-for (true behind Vercel or another trusted proxy). */
  trustForwardedFor: boolean;

  /** Finalized metadata responses kept in memory (about 1.5 KB each). */
  metadataCacheEntries: number;
}

export const DEFAULT_PROXY_CONFIG: ProxyConfig = {
  genesisHash: QMS_TESTNET_2.genesisHash,
  upstreamBase: "https://testnet.qmsscan.io",
  routePrefix: "/api/qubo",
  upstreamTimeoutMs: 15_000,
  bodyTimeoutMs: 120_000,
  upstreamRetries: 1,
  upstreamRetryDelayMs: 250,
  futureHeightSlack: 10,
  chainCacheMs: 10_000,
  chainStaleMs: 300_000,
  genesisCacheMs: 600_000,
  maxConcurrentInstances: 4,
  queueWaitMs: 2_000,
  maxQueue: 16,
  upstreamRatePerSecond: 1,
  upstreamBurst: 5,
  upstreamTokenWaitMs: 1_000,
  clientRatePerMinute: 120,
  clientBurst: 30,
  maxTrackedClients: 10_000,
  trustForwardedFor: true,
  metadataCacheEntries: 512,
};

/**
 * Builds the configuration from environment variables. Upstream URLs come
 * from the environment (Phase 2); everything else has an approved default.
 *
 * QMS_GENESIS_HASH, QMS_QUBO_UPSTREAM, QMS_RPC_URL (read by the chain source),
 * QUBO_PROXY_MAX_CONCURRENT, QUBO_PROXY_CLIENT_RPM, QUBO_PROXY_TRUST_FORWARDED_FOR.
 */
export function configFromEnv(env: Record<string, string | undefined>, base: ProxyConfig = DEFAULT_PROXY_CONFIG): ProxyConfig {
  const num = (k: string, d: number) => {
    const v = env[k];
    if (v == null || v === "") return d;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${k} must be a positive number`);
    return n;
  };
  const genesis = (env.QMS_GENESIS_HASH ?? base.genesisHash).toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(genesis)) throw new Error("QMS_GENESIS_HASH must be a 0x-prefixed 32-byte hex hash");
  const upstream = (env.QMS_QUBO_UPSTREAM ?? base.upstreamBase).replace(/\/+$/, "");
  if (!/^https?:\/\//.test(upstream)) throw new Error("QMS_QUBO_UPSTREAM must be an http(s) URL");
  return {
    ...base,
    genesisHash: genesis,
    upstreamBase: upstream,
    maxConcurrentInstances: num("QUBO_PROXY_MAX_CONCURRENT", base.maxConcurrentInstances),
    clientRatePerMinute: num("QUBO_PROXY_CLIENT_RPM", base.clientRatePerMinute),
    trustForwardedFor: env.QUBO_PROXY_TRUST_FORWARDED_FOR != null ? env.QUBO_PROXY_TRUST_FORWARDED_FOR === "true" : base.trustForwardedFor,
  };
}
