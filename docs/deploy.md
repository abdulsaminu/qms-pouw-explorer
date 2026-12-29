# Deploy

The site is a standard Next.js server application. It needs a Node.js runtime for the QUBO proxy (`/api/qubo/…`), so a static export does not work.

## Vercel

1. Import the repository at https://vercel.com/new.
2. Set **Root Directory** to `apps/web`. The framework is detected as Next.js.
3. Keep **Include source files outside of the Root Directory in the Build Step** on. The site uses the shared packages in `packages/`.
4. Use Node.js 22 or newer.
5. Add no environment variables, unless you need one from the table below.
6. Deploy.

Git LFS can stay off: only the tests use the LFS files.

Vercel then deploys every push to `main` to the production address, and other branches to preview addresses.

## Any Node.js host

```sh
pnpm install --frozen-lockfile
pnpm --filter @qms-pouw/web build
pnpm --filter @qms-pouw/web start          # port 3000
```

If browsers connect to Node.js directly, set `QUBO_PROXY_TRUST_FORWARDED_FOR=false`. The proxy otherwise trusts the `x-forwarded-for` header, which is right only behind a proxy that sets it.

## Environment variables

All are optional. None is a secret, and the project uses no keys or credentials.

| Variable | Default | Purpose |
|---|---|---|
| `QMS_RPC_URL` | `https://rpc.testnet.qms.finance` | RPC used by the server |
| `QMS_BLOCKSCOUT_API_URL` | `https://testnet.qmsscan.io/api/v2` | Blockscout API used by the server |
| `QMS_QUBO_UPSTREAM` | `https://testnet.qmsscan.io` | QUBO service behind the proxy |
| `QMS_GENESIS_HASH` | Testnet 2 genesis | Genesis hash the proxy requires |
| `QUBO_PROXY_MAX_CONCURRENT` | `4` | Matrix downloads at once, per server process |
| `QUBO_PROXY_CLIENT_RPM` | `120` | Proxy requests per minute, per client address and server process |
| `QUBO_PROXY_TRUST_FORWARDED_FOR` | `true` | Read the client address from `x-forwarded-for` |
| `NEXT_PUBLIC_QMS_NETWORK` | not set | `standin` builds against the synthetic service. Never set it for a public site |
| `NEXT_PUBLIC_QMS_STANDIN_URL` | `http://127.0.0.1:8599` | Address of the synthetic service, for `standin` builds |

The proxy's limits are kept in each server process, so a host that runs several processes allows more in total. To limit a public site strictly, add a rate rule at the host's firewall.

The browser's own addresses and genesis hash are in `packages/qms-data/src/config.ts`. After a testnet restart, change them there, and update `QMS_GENESIS_HASH` as well if you have set it.

## Check a deployment

These commands only read. They compare the site with values read directly from QMS and exit with 0 only if everything matches.

```sh
node tools/live-check/verify.mjs  --url https://your-site.example --page qubo --count 3 --out live-results/verify
node tools/live-check/network.mjs --url https://your-site.example --out live-results/network
```
