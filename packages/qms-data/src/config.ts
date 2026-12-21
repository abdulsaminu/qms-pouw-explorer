/**
 * Network configuration. Every base URL comes from here, so a mainnet or a
 * new testnet is a configuration change, not a code change.
 */
export interface NetworkConfig {
  name: string;
  chainId: number;
  /** Full genesis block hash. Caches are keyed by it; a change means the network was reset. */
  genesisHash: `0x${string}`;
  rpcUrl: string;
  /** Blockscout REST base, ending in /api/v2. */
  blockscoutApiUrl: string;
  /** Blockscout Phoenix socket URL. */
  blockscoutSocketUrl: string;
  /**
   * This explorer's own QUBO proxy base (built in a later stage). The browser
   * never calls the QMS /v1 routes directly: they send no CORS headers.
   */
  quboProxyBase: string;
}

/** QMS Testnet 2, values verified in Phase 1 (21 Dec 2026). */
export const QMS_TESTNET_2: NetworkConfig = {
  name: "QMS Testnet 2",
  chainId: 19480,
  genesisHash: "0xd6cc3645464c52b28689279443579352b41211474f0ed14b1fb9115b341cc8dc",
  rpcUrl: "https://rpc.testnet.qms.finance",
  blockscoutApiUrl: "https://testnet.qmsscan.io/api/v2",
  blockscoutSocketUrl: "wss://testnet.qmsscan.io/socket/v2/websocket?vsn=2.0.0",
  quboProxyBase: "/api/qubo",
};

/**
 * Network identifier used in proxy URLs and cache keys: the full genesis hash,
 * lower case (Phase 4 review: never a shortened prefix).
 */
export const genesisKey = (cfg: Pick<NetworkConfig, "genesisHash">): string => cfg.genesisHash.toLowerCase();
