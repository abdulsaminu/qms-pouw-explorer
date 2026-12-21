import { describe, expect, it } from "vitest";
import { configFromEnv, DEFAULT_PROXY_CONFIG } from "../src/index.js";

describe("approved provisional limits (Step 3 review)", () => {
  it("defaults: upstream 1 req/s burst 5; client 120/min burst 30; 4 concurrent instances; 15 s timeout", () => {
    expect(DEFAULT_PROXY_CONFIG).toMatchObject({
      upstreamRatePerSecond: 1,
      upstreamBurst: 5,
      clientRatePerMinute: 120,
      clientBurst: 30,
      maxConcurrentInstances: 4,
      upstreamTimeoutMs: 15_000,
      upstreamRetries: 1,
      futureHeightSlack: 10,
      metadataCacheEntries: 512,
    });
  });

  it("configFromEnv validates the genesis hash and upstream URL", () => {
    expect(configFromEnv({}).genesisHash).toBe(DEFAULT_PROXY_CONFIG.genesisHash);
    expect(() => configFromEnv({ QMS_GENESIS_HASH: "0x1234" })).toThrow(/GENESIS_HASH/);
    expect(() => configFromEnv({ QMS_QUBO_UPSTREAM: "ftp://x" })).toThrow(/URL/);
    expect(configFromEnv({ QMS_QUBO_UPSTREAM: "http://127.0.0.1:9/" }).upstreamBase).toBe("http://127.0.0.1:9");
    expect(configFromEnv({ QUBO_PROXY_TRUST_FORWARDED_FOR: "false" }).trustForwardedFor).toBe(false);
  });
});
