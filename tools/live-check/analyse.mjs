#!/usr/bin/env node
/**
 * Summarises a live-check run directory into summary.md.
 *
 *   node tools/live-check/analyse.mjs <dir>
 *
 * Exit codes: 0 complete; 2 incomplete or unreliable (malformed or truncated
 * logs, interrupted run, failed multi-tab assertions); 1 usage error.
 *
 * Nothing is dropped silently: every malformed line is listed with file and
 * line number, and figures from an interrupted run are labelled as partial.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isFatal, readJsonl } from "./lib/jsonl.mjs";

const range = (a) => (a.length ? `min ${Math.min(...a)}, max ${Math.max(...a)}` : "no samples");
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
// null/undefined/"" mean "not measured". (Number(null) is 0, which once counted a never-enriched block as enriched at 0 s.)
const num = (v) => (v == null || v === "" ? NaN : Number(v));
const host = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return "(unparseable URL)";
  }
};
const isQmsHost = (h) => /rpc\.testnet\.qms\.finance|testnet\.qmsscan\.io/.test(h);

/** @param {string} dir */
export function analyse(dir) {
  const out = [];
  const p = (s = "") => out.push(s);
  /** reasons the run is not a complete measurement */
  const incomplete = [];

  // ------------------------------------------------------------ inputs
  const logs = {
    requests: readJsonl(join(dir, "requests.jsonl")),
    events: readJsonl(join(dir, "events.jsonl")),
    browserRequests: readJsonl(join(dir, "browser-requests.jsonl")),
    browserEvents: readJsonl(join(dir, "browser-events.jsonl")),
  };
  const problems = Object.values(logs).flatMap((l) => l.problems);
  let probe = null;
  const summaryPath = join(dir, "summary.json");
  if (existsSync(summaryPath)) {
    try {
      probe = JSON.parse(readFileSync(summaryPath, "utf8"));
    } catch (e) {
      problems.push({ file: "summary.json", line: 0, kind: "malformed", message: `not valid JSON: ${e instanceof Error ? e.message : String(e)}`, snippet: "" });
    }
  }
  const pevt = logs.events.records;
  const preq = logs.requests.records;
  const breq = logs.browserRequests.records;
  const bevt = logs.browserEvents.records;

  const fatal = problems.filter(isFatal);
  if (fatal.length) incomplete.push(`${fatal.length} malformed or truncated log line${fatal.length === 1 ? "" : "s"} (listed under Log integrity)`);

  // Probe completeness: the probe writes "probe_end" after draining and writing summary.json.
  const probeRan = logs.events.exists || logs.requests.exists || probe != null;
  const probeEnded = pevt.some((e) => e.kind === "probe_end");
  const legacyProbe = probe != null && !pevt.some((e) => e.kind === "window_end" || e.kind === "probe_end");
  if (probeRan && !probeEnded && !legacyProbe) incomplete.push(probe ? "probe summary present but no probe_end event" : "probe was interrupted: no probe_end event and no summary.json");
  const browserRan = logs.browserEvents.exists || logs.browserRequests.exists;
  const browserEnded = existsSync(join(dir, "browser-done.json"));
  if (browserRan && !browserEnded) incomplete.push("browser run was interrupted: no browser-done.json");
  const failedAsserts = bevt.filter((e) => e.kind === "multitab_assert" && e.pass === false);
  if (failedAsserts.length) incomplete.push(`${failedAsserts.length} multi-tab assertion${failedAsserts.length === 1 ? "" : "s"} failed`);

  const data = probe?.data ?? (probeRan ? "probe run (no summary.json)" : "browser run");
  p(`# Live check summary — ${data}`);
  p();
  p(
    incomplete.length
      ? `**Status: INCOMPLETE.** Do not read the figures below as completed measurements. ${incomplete.join("; ")}.`
      : legacyProbe
        ? "**Status: parsed, completeness not confirmable.** All logs parsed, but this probe log predates end markers (probe_end), so it cannot show that every observation finished."
        : "**Status: complete.** All logs parsed; every run reached its end marker.",
  );
  p();
  p("## Log integrity");
  for (const l of Object.values(logs)) if (l.exists) p(`- ${l.file}: ${l.lines} lines, ${l.records.length} records, ${l.problems.length} problem${l.problems.length === 1 ? "" : "s"}`);
  if (problems.length) {
    p();
    p("| file:line | problem | text |");
    p("|---|---|---|");
    for (const x of problems.slice(0, 50)) p(`| ${x.file}:${x.line} | ${x.kind}: ${x.message.replace(/\|/g, "\\|")} | \`${x.snippet.replace(/`/g, "'").replace(/\|/g, "\\|")}\` |`);
    if (problems.length > 50) p(`| … | ${problems.length - 50} more | |`);
  }

  // ------------------------------------------------------------ probe
  if (probeRan) {
    const partial = probeEnded || legacyProbe ? "" : " (partial: run interrupted)";
    p();
    p(`Probe ${probe?.startedAt ?? pevt[0]?.t ?? "?"} → ${probe?.endedAt ?? "not finished"}${probe?.minutes ? ` (${probe.minutes} min window)` : ""}`);
    const c1 = probe?.c1 ?? pevt.find((e) => e.kind === "c1_rpc_identity");
    const c2 = probe?.c2 ?? pevt.find((e) => e.kind === "c2_blockscout_rest");
    p();
    p(`## 1. RPC identity${partial}`);
    p("```json");
    p(JSON.stringify(c1 ?? null, null, 2));
    p("```");
    p(`## 2. Blockscout REST${partial}`);
    p("```json");
    p(JSON.stringify(c2 ?? null, null, 2));
    p("```");

    p(`## 3. WebSocket${partial}`);
    const statuses = pevt.filter((e) => e.kind === "c3_socket_status");
    p(`Status changes: ${statuses.map((s) => `${s.t} ${s.status}`).join("; ") || "none"}`);
    p(`Pushes received: ${pevt.filter((e) => e.kind === "c3_push").length}`);

    p(`## 4. Arrival and enrichment${partial}`);
    const c4 = pevt.filter((e) => e.kind === "c4_block");
    const outcomeOf = (e) => e.outcome ?? (num(e.enrichedWithinS) >= 0 ? "enriched" : "unknown");
    const counts = { enriched: 0, not_enriched: 0, incomplete: 0, unknown: 0 };
    for (const e of c4) counts[outcomeOf(e)] = (counts[outcomeOf(e)] ?? 0) + 1;
    const droppedFull = pevt.filter((e) => e.kind === "c4_dropped");
    const st = probe?.c4?.stats;
    const drain = pevt.find((e) => e.kind === "drain");
    const windowEnd = pevt.find((e) => e.kind === "window_end");
    p(`Observed blocks: ${c4.length}.`);
    p(`- Enriched within the observation: ${counts.enriched}`);
    p(`- Not enriched after all scheduled checks: ${counts.not_enriched}`);
    p(`- Observation incomplete or interrupted: ${counts.incomplete}${counts.unknown ? `; outcome not recorded (older log format): ${counts.unknown}` : ""}`);
    p(`- Dropped, queue full: ${droppedFull.length}; queued but not started at the deadline: ${st?.droppedAtClose?.length ?? "n/a"}; arrivals after the deadline (not observed): ${st?.afterClose ?? "n/a"}`);
    if (windowEnd && !drain) p(`- **Run ended during the drain**: ${windowEnd.inFlight} observation(s) were in progress and have no result.`);
    if (drain) p(`- Drain: waited ${(drain.waitedMs / 1000).toFixed(1)} s of ${(drain.graceMs / 1000).toFixed(0)} s${drain.timedOut ? "; time limit reached, remaining observations recorded as incomplete" : ""}`);
    const en = c4.filter((e) => outcomeOf(e) === "enriched").map((e) => num(e.enrichedWithinS)).filter(Number.isFinite);
    const lag = c4.map((e) => num(e.seenLagS ?? e.pushLagS)).filter(Number.isFinite);
    p(`Seen lag after block timestamp: median ${median(lag)} s (${range(lag)})`);
    p(`Enriched by (upper bound, enriched blocks only): median ${median(en)} s (${range(en)}); RPC/Blockscout hash agreement: ${c4.filter((e) => e.hashAgree === true).length}/${c4.length}`);
    p();
    p("| height | source | seen lag s | last pending s | enriched by s | outcome | checks | hash agree |");
    p("|---|---|---|---|---|---|---|---|");
    for (const e of [...c4].sort((a, b) => a.height - b.height))
      p(`| ${e.height} | ${e.source ?? "push"} | ${e.seenLagS ?? e.pushLagS ?? "—"} | ${e.lastPendingS ?? "—"} | ${e.enrichedWithinS ?? "—"} | ${outcomeOf(e)}${e.reason ? ` (${e.reason})` : ""} | ${e.checksDone ?? e.checks ?? "—"}${e.checksPlanned ? `/${e.checksPlanned}` : ""} | ${e.hashAgree ?? "—"} |`);

    p(`## 5. Finality${partial}`);
    const c5 = probe?.c5 ?? pevt.filter((e) => e.kind === "c5_finality");
    const depths = c5.filter((r) => r.head != null && r.rpcFinalized != null).map((r) => r.head - r.rpcFinalized);
    const bsRows = c5.filter((r) => r.bsFinalityAtRpcFinalized !== undefined);
    p(`Unfinalized depth (head and finalized from one request): median ${median(depths)} (${range(depths)}) over ${depths.length} samples`);
    p(`Blockscout at the RPC finalized height: ${bsRows.map((r) => r.bsFinalityAtRpcFinalized).join(", ") || "no samples"}`);
    p(`Blockscout one above: ${bsRows.map((r) => r.bsFinalityAbove).join(", ") || "no samples"}`);
    const ahead = bsRows.filter((r) => r.bsFinalityAbove === "finalized");
    p(`Blockscout ahead of the RPC tag: ${ahead.length} reads; confirmed by a later RPC reading: ${ahead.filter((r) => r.bsAheadConfirmed === true).length}`);

    p(`## 7. Rewards and N+1 withdrawals${partial}`);
    const c7 = probe?.c7 ?? [];
    if (!probe) p(`No summary.json: ${pevt.find((e) => e.kind === "c7_rewards") ? "the sample ran (see events.jsonl), but per-block rows are only in summary.json" : "the sample did not complete"}.`);
    p(`Blocks: ${c7.length}; reconciliation match ${c7.filter((r) => r.reconciliation === "match").length}, differs ${c7.filter((r) => r.reconciliation === "differs").length}, n/a ${c7.filter((r) => r.reconciliation === "not_available").length}`);
    if (c7.length) {
      p("| height | new block | proof | burnt | shares % (m/p/b) | proof incl. | reconciliation | checks |");
      p("|---|---|---|---|---|---|---|---|");
      for (const r of c7) p(`| ${r.height} | ${r.newBlock} | ${r.proof} | ${r.burnt} | ${r.shares ? `${r.shares.miner}/${r.shares.proof}/${r.shares.burnt}` : "—"} | ${r.proofIncluded} | ${r.reconciliation} | ${(r.checks ?? []).filter((c) => !c.endsWith(":pass")).join(" ") || "all pass"} |`);
    }

    p(`## 6. Probe request rates and rate-limit headers${partial}`);
    const byHost = {};
    for (const r of preq) (byHost[host(r.url)] ??= []).push(r);
    for (const [h, rs] of Object.entries(byHost)) {
      const t0 = Date.parse(rs[0].t);
      const t1 = Date.parse(rs.at(-1).t);
      const min = Math.max(1, (t1 - t0) / 60000);
      const s429 = rs.filter((r) => r.status === 429).length;
      const errs = rs.filter((r) => r.error || (r.status && r.status >= 500)).length;
      const rem = rs.map((r) => r.rl?.remaining).filter((x) => x != null);
      p(`- ${h}: ${rs.length} requests over ${min.toFixed(1)} min = ${(rs.length / min).toFixed(1)}/min (includes one-off start-up and rewards reads); 429s: ${s429}; errors/5xx: ${errs}; x-ratelimit-remaining ${range(rem)}; latency median ${median(rs.map((r) => r.ms))} ms`);
    }
    if (probe?.budget) p(`- Expected steady state (probe design): RPC ${probe.budget.rpcPerMin}/min, Blockscout ${probe.budget.blockscoutPerMin}/min; worst with one retry per call: ${probe.budget.rpcWorstWithRetries} and ${probe.budget.blockscoutWorstWithRetries}/min`);
    const drift = pevt.filter((e) => e.kind === "schema_drift");
    p(`- Schema drift events: ${drift.length}`);
    for (const d of drift.slice(0, 10)) p(`  - ${JSON.stringify(d.d).slice(0, 200)}`);
    const errs = pevt.filter((e) => e.kind === "error");
    p(`- Probe errors: ${errs.length}`);
    for (const e of errs.slice(0, 10)) p(`  - ${e.t} ${e.label}: ${e.error}`);
  }

  // ------------------------------------------------------------ browser
  if (browserRan) {
    const partial = browserEnded ? "" : " (partial: run interrupted)";
    p();
    p(`## Browser run: requests by host and tab${partial}`);
    const steadyFrom = bevt.find((e) => e.kind === "steady_state_start")?.t;
    const steadyTo = bevt.find((e) => e.kind === "steady_state_end")?.t;
    const groups = {};
    for (const r of breq) (groups[`${r.tab} ${r.host}`] ??= []).push(r);
    p("| tab · host | requests | failed | 429 | 5xx |");
    p("|---|---|---|---|---|");
    for (const [k, rs] of Object.entries(groups)) p(`| ${k} | ${rs.length} | ${rs.filter((r) => r.failed).length} | ${rs.filter((r) => r.status === 429).length} | ${rs.filter((r) => r.status >= 500).length} |`);
    if (steadyFrom && steadyTo) {
      const win = breq.filter((r) => r.t >= steadyFrom && r.t <= steadyTo && r.tab === "A");
      const mins = (Date.parse(steadyTo) - Date.parse(steadyFrom)) / 60000;
      p();
      p(`Steady state, one tab, ${mins.toFixed(1)} min (${steadyFrom} → ${steadyTo}):`);
      const by = {};
      for (const r of win) {
        const key = r.host.includes("rpc") ? `RPC ${r.rpcMethod ?? ""}` : r.host.includes("qmsscan") ? `Blockscout ${r.path.split("?")[0].replace(/\/\d+/g, "/{n}")}` : `own origin ${r.path.split("?")[0].replace(/\/\d+/g, "/{n}").slice(0, 60)}`;
        by[key] = (by[key] ?? 0) + 1;
      }
      for (const [k, n] of Object.entries(by).sort((x, y) => y[1] - x[1])) p(`- ${k}: ${n} (${(n / mins).toFixed(1)}/min)`);
    } else if (!browserEnded) p("Steady-state window not reached.");

    const asserts = bevt.filter((e) => e.kind === "multitab_assert");
    p();
    p(`## Multi-tab coordination${partial}`);
    if (!asserts.length) p("No assertions recorded (log from an older app.mjs, or the run stopped before this section).");
    else {
      p("| assertion | result | detail |");
      p("|---|---|---|");
      for (const a of asserts) p(`| ${a.name} | ${a.pass ? "pass" : "**FAIL**"} | ${String(a.detail ?? "").replace(/\|/g, "\\|")} |`);
    }

    p();
    p(`## Check 8: SIMULATED faults (client-side fault injection)${partial}`);
    p("These faults were injected inside the test browser only. They are not upstream outages and not a real QMS network reset; QMS services were not disturbed.");
    for (const e of bevt.filter((e) => /^(fault_|reset_|blockscout_|rpc_|after_reset)/.test(String(e.kind))))
      p(`- ${e.t} ${e.kind} ${JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => k !== "t" && k !== "kind")))}`);

    p();
    p("## Other browser events");
    for (const e of bevt.filter((e) => !["screenshot", "websocket_new_block", "multitab_assert"].includes(String(e.kind)) && !/^(fault_|reset_|blockscout_|rpc_|after_reset)/.test(String(e.kind))))
      p(`- ${e.t} ${e.kind} ${JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => k !== "t" && k !== "kind")))}`);
    p(`- WebSocket new_block frames seen in the browser: ${bevt.filter((e) => e.kind === "websocket_new_block").length}`);
    const tabB = breq.filter((r) => r.tab === "B" && isQmsHost(r.host));
    p(`- Follower tab B → QMS hosts: ${tabB.length} requests`);
  }

  if (!probeRan && !browserRan) incomplete.push("no live-check logs found in this directory");
  return { markdown: out.join("\n") + "\n", status: incomplete.length ? "incomplete" : "complete", reasons: incomplete, problems };
}

// ------------------------------------------------------------ CLI
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dir = process.argv[2];
  if (!dir || !existsSync(dir)) {
    console.error("usage: node tools/live-check/analyse.mjs <run directory>");
    process.exit(1);
  }
  const r = analyse(dir);
  writeFileSync(join(dir, "summary.md"), r.markdown);
  console.log(r.markdown);
  if (r.status !== "complete") {
    console.error(`analyse: INCOMPLETE: ${r.reasons.join("; ")}`);
    for (const x of r.problems.filter(isFatal)) console.error(`  ${x.file}:${x.line}: ${x.kind}: ${x.message}`);
    process.exit(2);
  }
}
