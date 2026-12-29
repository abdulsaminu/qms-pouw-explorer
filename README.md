# QMS PoUW Explorer

An independent, read-only explorer for QMS Network Testnet 2 (chain 19480). It shows the QUBO problem carried by each block and lets you recompute the reported objective in your own browser, with exact integers.

**Live site:** https://web-five-black-42.vercel.app

> **Disclaimer.** This is an independent project. It is not operated, endorsed or audited by QMS Network. Testnet reward values are placeholder parameters and carry no monetary value.
>
> Verified means the explorer independently recomputed the published QUBO objective and confirmed that it matches the reported value. It does not verify the mining lottery, solver-state hash, nonce eligibility or QMS consensus process.

## What it does

| Page | Shows |
|---|---|
| Overview `/` | Latest finalized QUBO result, live block stream, network figures |
| Blocks `/blocks`, `/block/{height}` | Recent blocks; for each block: header, mining data, rewards, withdrawals, transactions, and cross-checks between sources |
| QUBO `/qubo/{height}` | Problem facts, reported solution, in-browser verification, and any 8 × 8 window of the 1,024 × 1,024 coefficients |
| Rewards `/network/rewards` | How rewards were shared out over up to 500 recent finalized blocks, fees, and matching withdrawals |
| Finality `/network/finality` | Head, safe and finalized heights, blocks awaiting finality, finality lag measured in the open tab |
| Data sources `/data` | Every source and its status, the evidence labels, what is checked and what is not |

Each figure or panel uses one of four evidence labels:

- **Observed**: reported by a QMS data source and shown as reported.
- **Calculated**: worked out by this explorer from reported data.
- **Unavailable**: no source reports it, or the source did not answer.
- **Unverified**: shown as reported, but not checked, or its meaning is not confirmed.

## How verification works

1. You select **Verify in your browser**. Nothing is downloaded before that.
2. The browser downloads the block's published matrix (about 4.3 MB, compressed) through this site's proxy. A Web Worker decompresses and parses it as it arrives.
3. The engine checks the file's structure, then recomputes the objective of the reported 1,024-bit solution with BigInt. No value passes through a JavaScript `Number` where it could lose precision.
4. The page compares the result with the reported objective and shows *Objective verified* or *Mismatch*, with both values.

Downloads can be cancelled. A failed or cut-off download gives an error and a retry, never a result.

## Known limits

- An objective match says nothing about the mining lottery, the winning nonce, the instance hash, the solver-state hash or consensus, or whether the solution is the best possible.
- Net issuance is shown as unavailable: the sources report how rewards are shared out, not total new supply.
- Rewards covers recent blocks only. There is no historical database.
- How QMS defines the RPC "safe" tag is not confirmed.
- The explorer depends on public QMS services. Their outages, rate limits or undocumented changes affect it.
- If the testnet restarts with a new genesis, the site hides its data until it is configured for the new one.
- Phone layouts are tested in an emulated browser, not on physical phones. Only Chromium is covered by automated tests.
- Testnet 2 only.

## Architecture

```
browser ── JSON-RPC ───────────────► rpc.testnet.qms.finance
        ── REST and WebSocket ─────► testnet.qmsscan.io  (Blockscout)
        ── /api/qubo/… (this site) ► testnet.qmsscan.io/v1  (QUBO service)
```

The QUBO service sends no CORS headers, so a browser on another site cannot read it. The site's own proxy forwards those requests. It accepts only known routes, checks the network's genesis hash, limits rates and concurrency, and streams the matrix through without changing it. There is no database, account, wallet or contract.

| Path | Purpose |
|---|---|
| `apps/web` | Next.js 15 application |
| `packages/qubo-engine` | Dependency-free streaming parser, exact BigInt objective, structural checks |
| `packages/qms-data` | RPC, Blockscout and QUBO metadata clients, zod schemas, typed errors |
| `packages/qubo-proxy` | The QUBO proxy, as a `Request → Response` handler |
| `tools/qms-standin` | Local synthetic QMS service with failure switches, for tests and development. Not real chain data |
| `tools/live-check` | Read-only checks against the real testnet ([guide](tools/live-check/README.md)) |
| `fixtures` | Saved real responses and three real matrices from Testnet 2, used by the tests |

## Set up

You need Node.js 22 or newer, pnpm 10.28, [Git LFS](https://git-lfs.com), and Google Chrome for the browser tests.

```sh
git lfs install
git clone https://github.com/abdulsaminu/qms-pouw-explorer
cd qms-pouw-explorer
git lfs pull
corepack enable          # provides the pnpm version named in package.json
pnpm install --frozen-lockfile
```

**Git LFS.** The three test matrices in `fixtures/qubo/*/instance.mtx.gz` (13 MB) are stored in Git LFS. Without `git lfs pull` they are small text pointers, and the engine, proxy and browser tests that read them fail. The site itself does not use them, so it builds and runs without LFS.

Run it:

```sh
pnpm --filter @qms-pouw/web dev            # real Testnet 2 data, http://localhost:3000
```

Or without the network, on synthetic data (every page then says "Synthetic data"):

```sh
pnpm --filter @qms-pouw/web standin        # terminal 1
pnpm --filter @qms-pouw/web dev:standin    # terminal 2
```

## Checks

```sh
pnpm typecheck
pnpm test:all                              # unit tests, in Node.js and headless Chrome
pnpm --filter @qms-pouw/web build          # production build

pnpm --filter @qms-pouw/web build:standin  # then the end-to-end and accessibility tests,
pnpm --filter @qms-pouw/web e2e            # against the synthetic service
```

If Chrome is not at `/usr/bin/google-chrome`, set `CHROME_PATH`. The end-to-end build replaces the production build in `apps/web/.next`; run `build` again before you serve or deploy it.

GitHub Actions runs all of these on every pull request and every push to `main`. They use saved real data and synthetic data only. Checks against the live testnet are separate and are run by hand: see [tools/live-check](tools/live-check/README.md).

## Deploy

See [docs/deploy.md](docs/deploy.md). No environment variable is required.

## Licence

[MIT](LICENSE)
