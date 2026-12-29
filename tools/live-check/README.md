# Live integration checks (QMS Testnet 2, read-only)

The machine must be able to reach `rpc.testnet.qms.finance` and `testnet.qmsscan.io`.

```sh
pnpm install
RUN=live-results/$(date -u +%Y%m%dT%H%M%SZ)

# 1. Probe: checks 1–7 (RPC identity, Blockscout REST, socket, enrichment,
#    finality, request rates, rewards/withdrawals). Start-up reads and the
#    rewards sample first; then the observation window (6 min by default);
#    then up to 105 s (+5 s hard limit) while outstanding observations finish.
NODE_USE_ENV_PROXY=1 pnpm exec tsx tools/live-check/probe.ts --minutes 6 --out $RUN

# 2. Browser run: live app, asserted multi-tab coordination (HTTP and WebSocket
#    per tab), screenshots, asserted check 8 (SIMULATED faults: client-side
#    fault injection in the test browser). Exit 1 if any assertion fails.
pnpm --filter @qms-pouw/web exec next build --no-lint          # live build: no NEXT_PUBLIC_QMS_NETWORK
(cd apps/web && NODE_USE_ENV_PROXY=1 npx next start -p 3100 -H 127.0.0.1 &)
node tools/live-check/app.mjs --out $RUN

# 3. Summary: exit 0 complete, 2 incomplete or failed, 3 unconfirmed (older log)
node tools/live-check/analyse.mjs $RUN
```

Verification check (separate from the three steps above). It clicks "Verify in
your browser" on real blocks of a running explorer, local or deployed, and
compares the values shown with the QMS service read directly:

```sh
NODE_USE_ENV_PROXY=1 node tools/live-check/verify.mjs --url http://127.0.0.1:3100 --out $RUN   # writes verify.json and screenshots; add --page qubo to check coefficients too
```

Rewards and Finality check: recomputes the Rewards totals from Blockscout over
the range the page names, and brackets the Finality heights between two direct
RPC reads.

```sh
NODE_USE_ENV_PROXY=1 node tools/live-check/network.mjs --url http://127.0.0.1:3100 --out $RUN   # writes network.json and screenshots
```

Rules: no wallets, keys, transactions or token transfers. Always
label results LIVE or SYNTHETIC.

## Options

| Script | Option | Meaning |
|---|---|---|
| probe.ts | `--minutes n` | Observation window, 0.5 to 60 (default 6). Anything else is rejected with an error. |
| probe.ts | `--drain-seconds n` | After the window, how long to wait for observations in progress, 0 to 300 (default 105: the last check is at +90 s). |
| probe.ts, app.mjs | `--standin` | Run against the local synthetic stand-in (`tools/qms-standin`) to test the scripts. Results are SYNTHETIC. |
| app.mjs | `--base url` | The explorer to check (default `http://127.0.0.1:3100`). A deployed site works too. |
| app.mjs | `--negative-control` | Stand-in only. Breaks two expectations on purpose (the follower opens its own WebSocket; the RPC fault is not injected) to show the assertions catch them. Expected to FAIL. |
| all | `--out dir` | Run directory. |

## What the probe measures, and how

- **Arrivals.** Every new block during the window is observed: from the socket while it is open, otherwise from the head read by the finality loop (`source: poll`). Up to 12 observations run at once and 24 more can wait; anything beyond is dropped and recorded (`c4_dropped`). There is no cap on how many blocks are observed over a run.
- **Enrichment.** Each block is checked at +5, +15, +30, +60 and +90 s after it was seen, stopping once enriched. Each observation ends as one of:
  - `enriched`: a check saw PoUW data;
  - `not_enriched`: every scheduled check answered and none saw it;
  - `incomplete`: a check failed, or the run ended before the schedule finished. Never reported as "not enriched".
- **Window.** Start-up reads (checks 1 and 2) and the rewards sample (check 7) run first and are not part of the window. The window starts after them (`window_start`) and lasts exactly `--minutes`; `summary.json` records its requested and measured length (`window`).
- **Deadline.** At the end of the window the probe closes its intake first, before stopping anything else. `window_end` marks that moment. In the same step, queued-but-unstarted blocks are recorded as dropped. A block offered later, by push or by polling, is recorded only as an after-window arrival (`after_window_arrival` event; `afterClose` and `afterCloseArrivals` in `c4.stats`). It is not observed and is in no other count, and its frame is not in `c3.frames`.
- **Shutdown, hard-bounded.** After the deadline, in order: the probe closes the socket, stops polling (waiting at most 20 s for a cycle in progress), and waits up to `--drain-seconds` for the observations accepted before the deadline. Then it signals the rest to stop: Blockscout reads are cancelled (their fetch is aborted), and an RPC read is abandoned. Observations that still have not stopped 5 s later are recorded as incomplete ("abandoned") and anything they report later is discarded. So the drain never takes longer than `--drain-seconds` + 5 s. `probe_end` is written only after this, so an interrupted run is recognisable.
- **Counts by source.** `summary.json` keeps WebSocket frames, push arrivals and polling arrivals apart (`c3.frames`, `c3.push`, `c3.poll`: offered, observed to a result, abandoned, dropped, repeats).
- **Rewards sample.** Blockscout pages blocks by keyset: `/blocks?type=block&block_number=N` returns heights below N, newest first. The probe asks for N = finalized + 1, checks the page that came back (`c7Sample`). The contract: the page is not empty, its first height is exactly the finalized height, and heights are strictly descending (so none is above finalized). Anything else fails the check (`ok: false`) and makes coverage incomplete, including a page that starts below finalized because Blockscout has not indexed that block yet; run the probe again in that case. A hole further down the page is only noted.
- **Log format.** `summary.json` and the first event (`run_start`) carry `format: "qms-live-check/probe@3"`.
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

`analyse.mjs` reads every log strictly. Malformed lines, non-object records, blank lines and a cut-off last line (an interrupted write) are listed with file and line number; none are dropped silently. It reports separately whether each run **ended normally** and whether **measurement coverage** is complete, and returns one status (`analyse()`'s `status`, and the exit code):

| Status | Exit | When |
|---|---|---|
| complete | 0 | Every run reached its end markers and coverage is complete |
| failed | 2 | A multi-tab or check 8 assertion failed |
| incomplete | 2 | A log line is malformed or truncated; a run was interrupted, or its end cannot be verified (missing `events.jsonl`, `summary.json` or end markers, or an unrecognised format); blocks were dropped (queue full or at the deadline), abandoned or observed incompletely; the window was shorter than requested; blocks that arrived after the window were observed; the rewards page was not the intended range, or its check is missing from a current-format log; or a current-format browser run has a `browser-done.json` that is malformed, lacks an expected assertion, contains one that is not expected, or disagrees with `browser-events.jsonl` on any assertion |
| unconfirmed | 3 | An older probe log (probe@1, up to e92e5c1), recognised by its exact shape: parsed, but it has no end markers, so it is never reported as complete |

Logs are told apart by `format`. Without it, a log is treated as probe@2 (2d45b42) if `summary.json` has `c4.outcomes`, in which case its end markers are required, or as probe@1 only if every sign of the older shape is present. Anything else is incomplete. Arrivals after the window closed are reported but are outside the window, so they are not a coverage gap. Sections from an interrupted run are labelled *partial*.

`lib/browser.mjs` lists the assertions a completed browser run must contain; `app.mjs` refuses to record any other, and the analyser rejects any other. A browser run counts as ended only once its log format and `browser-done.json` have been validated, so a browser log with no format (before 523a376) is incomplete. It also defines the QMS hosts, compared as whole host names. HTTP requests, WebSocket connections and WebSocket frames per tab all count QMS hosts only.
