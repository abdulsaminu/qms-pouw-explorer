# QMS PoUW Explorer

An independent analytics and verification explorer for QMS Network Testnet 2 (chain 19480), focused on Proof-of-Useful-Work and the QUBO problems each block carries.

> **Disclaimer.** This is an independent project. It is not operated, endorsed or audited by QMS Network. Testnet reward values are placeholder parameters and carry no monetary value.
>
> Verified means the explorer independently recomputed the published QUBO objective and confirmed that it matches the reported value. It does not verify the mining lottery, solver-state hash, nonce eligibility or QMS consensus process.

## Packages

| Package | Purpose |
|---|---|
| `packages/qms-data` | API clients (RPC, Blockscout, QUBO metadata), zod schemas, normalisation into `PoUWBlock`, typed errors |
| `packages/qubo-engine` | Dependency-free streaming parser, exact BigInt objective, structural checks and verification |
| `packages/qubo-proxy` | Same-origin QUBO proxy (`Request → Response` handler): genesis-keyed routes, validation, stream-through gzip, caching headers, timeouts, concurrency and rate limits |

## Development

```sh
pnpm install
pnpm test            # Node.js (all three packages)
pnpm test:browser    # headless Chromium (set CHROME_PATH if Chrome is not at /usr/bin/google-chrome)
pnpm typecheck
```

Golden QUBO instances live in `fixtures/qubo/` (Git LFS). Phase 1 API samples live in `fixtures/samples/`, committed as captured.

## Licence

MIT
