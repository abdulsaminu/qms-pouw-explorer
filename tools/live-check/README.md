# Live integration checks (QMS Testnet 2, read-only)

Requires a session whose network allows `rpc.testnet.qms.finance` and `testnet.qmsscan.io`.

```sh
pnpm install
RUN=live-results/$(date -u +%Y%m%dT%H%M%SZ)

# 1. Probe: checks 1–7 (RPC identity, Blockscout REST, socket, enrichment,
#    finality, request rates, rewards/withdrawals). ~7 minutes.
NODE_USE_ENV_PROXY=1 pnpm exec tsx tools/live-check/probe.ts --minutes 6 --out $RUN

# 2. Browser run: live app, multi-tab, screenshots, check 8 (fault injection in the browser).
pnpm --filter @qms-pouw/web exec next build --no-lint          # live build: no NEXT_PUBLIC_QMS_NETWORK
(cd apps/web && NODE_USE_ENV_PROXY=1 npx next start -p 3100 -H 127.0.0.1 &)
node tools/live-check/app.mjs --out $RUN

# 3. Summary
node tools/live-check/analyse.mjs $RUN
```

Rules: no wallets, keys, transactions or token transfers; do not push or deploy;
label results LIVE vs SYNTHETIC (`--standin` dry runs are SYNTHETIC).
