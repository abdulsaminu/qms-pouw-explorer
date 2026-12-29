import { QMS_TESTNET_2, type NetworkConfig } from "@qms-pouw/qms-data";

/**
 * Network selection. Production uses the verified Testnet 2 endpoints.
 * `NEXT_PUBLIC_QMS_NETWORK=standin` points the browser at the local synthetic
 * stand-in (tools/qms-standin) used for development, end-to-end tests and
 * screenshots; every page then shows a "Synthetic data" notice.
 */
export const STANDIN = process.env.NEXT_PUBLIC_QMS_NETWORK === "standin";
const STANDIN_BASE = process.env.NEXT_PUBLIC_QMS_STANDIN_URL ?? "http://127.0.0.1:8599";

export const NETWORK: NetworkConfig = STANDIN
  ? {
      ...QMS_TESTNET_2,
      name: "QMS Testnet 2 (synthetic stand-in)",
      rpcUrl: `${STANDIN_BASE}/rpc`,
      blockscoutApiUrl: `${STANDIN_BASE}/api/v2`,
      // The stand-in has no Phoenix socket, so the polling fallback is exercised.
      blockscoutSocketUrl: "",
    }
  : QMS_TESTNET_2;

/** Server-side endpoints (server components and the proxy route). */
export function serverNetwork(): NetworkConfig {
  return {
    ...NETWORK,
    rpcUrl: process.env.QMS_RPC_URL ?? NETWORK.rpcUrl,
    blockscoutApiUrl: process.env.QMS_BLOCKSCOUT_API_URL ?? NETWORK.blockscoutApiUrl,
  };
}

export const REPOSITORY = "https://github.com/abdulsaminu/qms-pouw-explorer";

/** External explorer for transaction and address detail (search rules, Transactions tab). */
export const EXTERNAL_EXPLORER = "https://testnet.qmsscan.io";
export const externalTx = (hash: string) => `${EXTERNAL_EXPLORER}/tx/${hash}`;
export const externalAddress = (addr: string) => `${EXTERNAL_EXPLORER}/address/${addr}`;

export const NETWORK_CHIP = { long: "Testnet 2 · 19480", short: "T2" } as const;

/** Phase 2 polling cadences (ms). */
export const CADENCE = {
  headFallback: 5_000,
  finalized: 10_000,
  stats: 30_000,
  /** Enrichment re-checks after a block first appears. */
  enrichment: [10_000, 20_000, 40_000, 60_000],
  /** Recent window: 10 Blockscout pages of 50, spread over ~30 s. */
  windowSize: 500,
  pageSize: 50,
  backfillSpacing: 3_000,
  genesisCheck: 600_000,
} as const;
