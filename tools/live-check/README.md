# Live integration checks (QMS Testnet 2, read-only)

Requires a session whose network allows `rpc.testnet.qms.finance` and `testnet.qmsscan.io`.

```sh
pnpm install
RUN=live-results/$(date -u +%Y%m%dT%H%M%SZ)

# 1. Probe: checks 1–7 (RPC identity, Blockscout REST, socket, enrichment,
#    finality, request rates, rewards/withdrawals). Window 6 min by default,
#    then up to 105 s more while outstanding observations finish.
NODE_USE_ENV_PROXY=1 pnpm exec tsx tools/live-check/probe.ts --minutes 6 --out $RUN

# 2. Browser run: live app, asserted multi-tab coordination, screenshots,
#    check 8 (SIMULATED faults: client-side fault injection in the test browser).
pnpm --filter @qms-pouw/web exec next build --no-lint          # live build: no NEXT_PUBLIC_QMS_NETWORK
(cd apps/web && NODE_USE_ENV_PROXY=1 npx next start -p 3100 -H 127.0.0.1 &)
node tools/live-check/app.mjs --out $RUN

# 3. Summary (exit 2 if any log is malformed or truncated, a run was
#    interrupted, or a multi-tab assertion failed)
node tools/live-check/analyse.mjs $RUN
```

Rules: no wallets, keys, transactions or token transfers; do not push or deploy;
label results LIVE vs SYNTHETIC.

## Options

| Script | Option | Meaning |
|---|---|---|
| probe.ts | `--minutes n` | Observation window, 0.5 to 60 (default 6). Anything else is rejected with an error. |
| probe.ts | `--drain-seconds n` | After the window, how long to wait for observations in progress, 0 to 300 (default 105: the last check is at +90 s). |
| probe.ts, app.mjs | `--standin` | Run against the local synthetic stand-in (`tools/qms-standin`) to test the scripts. Results are SYNTHETIC. |
| all | `--out dir` | Run directory. |

## What the probe measures, and how

- **Arrivals.** Every new block during the window is observed: from the socket while it is open, otherwise from the head read by the finality loop (`source: poll`). Up to 12 observations run at once and 24 more can wait; anything beyond is dropped and recorded (`c4_dropped`). There is no cap on how many blocks are observed over a run.
- **Enrichment.** Each block is checked at +5, +15, +30, +60 and +90 s after it was seen, stopping once enriched. Each observation ends as one of:
  - `enriched`: a check saw PoUW data;
  - `not_enriched`: every scheduled check answered and none saw it;
  - `incomplete`: a check failed, or the run ended before the schedule finished. Never reported as "not enriched".
- **Shutdown.** At the end of the window the probe stops accepting arrivals, stops polling, records queued-but-unstarted blocks as dropped, waits up to `--drain-seconds` for observations in progress, and then marks any still running as incomplete. `probe_end` is written only after this, so an interrupted run is recognisable.
- **Polling.** The finality loop schedules itself: each cycle starts 10 s after the previous one *finished*, so slow responses never overlap.

## Request budget

HTTP requests as logged in `requests.jsonl` (viem sends parallel RPC calls as one batched request). Steady state, at about 6 blocks a minute (`expectedRates()` in `lib/observe.ts`):

| | Per minute | Made up of |
|---|---|---|
| RPC | ≈ 14 | 6 finality cycles (finalized + head in one batch), ≤ 2 finality re-reads, 6 block headers |
| Blockscout | ≤ 34 | ≤ 5 checks × 6 blocks (fewer once enriched; typically 2–3), 4 finality comparisons |
| Worst case with one retry per call | RPC ≤ 28, Blockscout ≤ 68 | |

These figures hold whether or not the socket is open: the arrival fallback reuses the finality loop's head reading, so it adds no requests (the earlier probe added a 5 s head poll, about 12 RPC requests a minute, when the socket was down). One-off reads: start-up (4 RPC, 2 Blockscout) and the rewards sample (1 Blockscout page, about 16 RPC batches). Blockscout allows 300 requests per ~60 s window per address, and that allowance may be shared with other traffic from the same address.

## Analyser

`analyse.mjs` reads every log strictly. Malformed lines, non-object records, blank lines and a cut-off last line (an interrupted write) are listed with file and line number; none are dropped silently. The report starts with a status line, and the command exits 2, when:

- any log line is malformed or truncated;
- the probe did not reach `probe_end`, or the browser run did not write `browser-done.json`;
- a multi-tab assertion failed.

Sections from an interrupted run are labelled *partial*.
