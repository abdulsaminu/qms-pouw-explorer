#!/usr/bin/env node
/**
 * Summarises a live-check run directory into summary.md.
 *
 *   node tools/live-check/analyse.mjs <dir>
 *
 * Status (machine-readable `status`, and the exit code):
 *   complete     0  every run reached its end marker, and coverage is complete
 *   failed       2  an assertion failed (multi-tab or check 8)
 *   incomplete   2  a log is malformed or cut off, a run was interrupted or its
 *                   completion cannot be verified, or observations are missing
 *                   (dropped, abandoned or incomplete), or the window was short
 *   unconfirmed  3  an older probe log (format probe@1, recognised by its shape)
 *                   that predates end markers: parsed, but completion cannot be
 *                   shown; never reported as complete
 *   (usage error 1)
 *
 * Run status (did the run end normally?) and measurement coverage (was every
 * block in the window observed to a result?) are reported separately.
 *
 * Nothing is dropped silently: every malformed line is listed with file and
 * line number, and figures from an interrupted run are labelled as partial.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { BROWSER_FORMAT, browserDoneProblems, isQmsHost, isQmsUrl } from "./lib/browser.mjs";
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
  /** Failed assertions: status "failed". */
  const failures = [];
  /** Why measurement coverage is incomplete (the run may still have ended normally). */
  const coverageGaps = [];
  const has = (kind) => pevt.some((e) => e.kind === kind);

  // ------------------------------------------------------------ probe: format and completion
  // probe@3: format in summary.json and in the first event (run_start); all end markers required.
  // probe@2 (2d45b42): no format field, but c4.outcomes and window_end / drain / probe_end.
  // probe@1 (up to e92e5c1): no format and no end markers. Recognised only by its exact shape,
  //   and never reported as complete. Anything else without a verifiable marker is incomplete.
  const probeRan = logs.events.exists || logs.requests.exists || probe != null;
  const startEvt = pevt.find((e) => e.kind === "run_start");
  const declared = probe?.format ?? startEvt?.format ?? null;
  const markerKinds = ["run_start", "window_start", "window_end", "drain", "probe_end", "c4_dropped", "c7_sample"];
  const c4IsArray = Array.isArray(probe?.c4);
  const looksV2 = !declared && probe != null && probe.c4 != null && !c4IsArray && probe.c4.outcomes != null;
  const looksV1 =
    !declared &&
    probe != null &&
    c4IsArray &&
    probe.c1 != null &&
    logs.events.exists &&
    !fatal.length &&
    !markerKinds.some(has) &&
    pevt.some((e) => e.kind === "c1_rpc_identity") &&
    pevt.filter((e) => e.kind === "c4_block").every((e) => e.outcome === undefined);
  const probeFormat = declared ?? (looksV2 ? "probe@2 (inferred)" : looksV1 ? "probe@1 (inferred)" : null);
  const legacyProbe = looksV1;
  let probeEnded = false;
  if (probeRan) {
    const missing = (kinds) => kinds.filter((k) => !has(k));
    if (declared) {
      const need = missing(["run_start", "window_start", "window_end", "drain", "probe_end"]);
      if (!logs.events.exists) incomplete.push("probe: events.jsonl is missing, so completion cannot be verified");
      else if (need.length) incomplete.push(`probe was interrupted: no ${need.join(", ")} event${need.length === 1 ? "" : "s"}`);
      if (!probe) incomplete.push("probe: summary.json is missing or unreadable");
      else if (probe.format !== declared || (startEvt && startEvt.format !== declared))
        incomplete.push(`probe: format differs between summary.json (${probe.format ?? "none"}) and events.jsonl (${startEvt?.format ?? "none"})`);
      probeEnded = logs.events.exists && !need.length && probe != null;
    } else if (looksV2) {
      const need = missing(["window_end", "drain", "probe_end"]);
      if (!logs.events.exists) incomplete.push("probe: events.jsonl is missing, so completion cannot be verified");
      else if (need.length) incomplete.push(`probe was interrupted: no ${need.join(", ")} event${need.length === 1 ? "" : "s"}`);
      probeEnded = logs.events.exists && !need.length;
    } else if (!looksV1) {
      incomplete.push(
        probe == null
          ? "probe: no summary.json and no verifiable completion marker (run interrupted, or not a probe log)"
          : "probe: log format not recognised and no verifiable completion marker",
      );
    }
  }

  // ------------------------------------------------------------ probe: measurement coverage
  // A run can end normally and still miss blocks. Arrivals after the window are outside it and do not count.
  const st = probe?.c4?.stats;
  const c4Events = pevt.filter((e) => e.kind === "c4_block");
  if (probeRan && !legacyProbe && probe?.c4 && !c4IsArray) {
    const o = probe.c4.outcomes ?? {};
    if (st?.droppedQueueFull?.length) coverageGaps.push(`${st.droppedQueueFull.length} block(s) dropped because the queue was full`);
    if (st?.droppedAtClose?.length) coverageGaps.push(`${st.droppedAtClose.length} block(s) queued but not started by the deadline`);
    if (st?.abandoned) coverageGaps.push(`${st.abandoned} observation(s) abandoned at the drain limit`);
    const inc = (o.incomplete ?? 0) - (st?.abandoned ?? 0);
    if (inc > 0) coverageGaps.push(`${inc} observation(s) incomplete (checks failed or cut short)`);
  }
  if (probe?.window) {
    const short = probe.window.requestedMs - probe.window.measuredMs;
    if (short > 2_000) coverageGaps.push(`observation window ${(probe.window.measuredMs / 1000).toFixed(1)} s, ${(short / 1000).toFixed(1)} s shorter than requested`);
  } else if (declared) coverageGaps.push("observation window not recorded");
  else if (looksV2) coverageGaps.push("observation window length not verifiable (probe@2 measured it from the start of the run, including start-up reads)");
  // The deadline must hold: an observation accepted after the window closed would inflate checks 3 and 4.
  // (523a376 closed intake only after polling had stopped, so its logs can contain some.)
  const windowEndMs = Date.parse(probe?.window?.endedAt);
  const late = (Array.isArray(probe?.c4?.observations) ? probe.c4.observations : []).filter((o) => o.seenAt > windowEndMs);
  if (late.length) coverageGaps.push(`${late.length} observation(s) of blocks that arrived after the window closed are mixed into the results`);
  // Rewards sample. The current format always records the page it used, so a missing record is a gap too.
  const sample = probe?.c7Sample;
  const samplePageProblems = !sample
    ? []
    : [
        ...(Array.isArray(sample.problems) ? sample.problems : []),
        // Checked here as well: 523a376 only noted a page that started below finalized.
        ...(sample.ok === true && !(Number.isInteger(sample.finalized) && sample.top === sample.finalized) ? [`page starts at ${sample.top ?? "an unknown height"}, not at finalized ${sample.finalized ?? "(not recorded)"}`] : []),
      ];
  const sampleOk = sample?.ok === true && !samplePageProblems.length;
  if (sample && !sampleOk) coverageGaps.push(`rewards sample not from the intended heights: ${samplePageProblems.join("; ") || "no result recorded"}`);
  else if (!sample && declared && probe) coverageGaps.push("rewards sample missing: no page check (c7Sample) recorded");
  if (coverageGaps.length) incomplete.push(`measurement coverage incomplete: ${coverageGaps.join("; ")}`);

  // ------------------------------------------------------------ browser: completion and assertions
  const donePath = join(dir, "browser-done.json");
  const browserRan = logs.browserEvents.exists || logs.browserRequests.exists || existsSync(donePath);
  let browserDone = null;
  let doneParsed = false;
  if (existsSync(donePath)) {
    try {
      browserDone = JSON.parse(readFileSync(donePath, "utf8"));
      doneParsed = true;
    } catch (e) {
      problems.push({ file: "browser-done.json", line: 0, kind: "malformed", message: `not valid JSON: ${e instanceof Error ? e.message : String(e)}`, snippet: "" });
      incomplete.push("browser-done.json is unreadable");
    }
  }
  if (browserRan && !existsSync(donePath)) incomplete.push("browser run was interrupted: no browser-done.json");
  const synthetic = /SYNTHETIC/.test(String(bevt.find((e) => e.kind === "run")?.data ?? ""));
  const runFormat = bevt.find((e) => e.kind === "run")?.format ?? null;
  const browserFormat = runFormat ?? browserDone?.format ?? null;
  const asserts = bevt.filter((e) => e.kind === "multitab_assert" || e.kind === "check8_assert");
  const failedAsserts = asserts.filter((e) => e.pass === false);
  /** Set only once the format and the completion file have been validated. */
  let browserEnded = false;
  if (failedAsserts.length)
    failures.push(`${failedAsserts.length} browser assertion${failedAsserts.length === 1 ? "" : "s"} failed (${[...new Set(failedAsserts.map((a) => (a.kind === "check8_assert" ? "check 8" : "multi-tab")))].join(", ")})`);
  if (browserRan && browserFormat) {
    // Current app.mjs: both assertion groups must be present, and agree with browser-done.json.
    for (const [kind, label] of [
      ["multitab_assert", "multi-tab"],
      ["check8_assert", "check 8"],
    ])
      if (!bevt.some((e) => e.kind === kind)) incomplete.push(`browser: no ${label} assertions recorded`);
    // The completion file must be well formed and agree with the event log on every assertion.
    if (doneParsed) {
      const recorded = asserts.map((e) => ({ group: e.kind === "check8_assert" ? "check8" : "multitab", name: e.name, pass: e.pass }));
      const doneProblems = browserDoneProblems(browserDone, browserFormat, recorded, synthetic);
      if (browserFormat !== BROWSER_FORMAT) doneProblems.unshift(`unknown browser log format ${browserFormat}`);
      if (runFormat == null) doneProblems.unshift("browser-events.jsonl has no run event with a format");
      browserEnded = !doneProblems.length;
      if (doneProblems.length) incomplete.push(`browser: completion not verified: ${doneProblems.join("; ")}`);
      const failedInDone = Array.isArray(browserDone?.assertions) ? browserDone.assertions.filter((a) => a?.pass === false).length : 0;
      if (failedInDone && !failedAsserts.length) failures.push(`${failedInDone} browser assertion${failedInDone === 1 ? "" : "s"} failed according to browser-done.json`);
    }
  } else if (browserRan && doneParsed) incomplete.push("browser: no log format in browser-events.jsonl or browser-done.json, so completion cannot be verified");

  const status = failures.length ? "failed" : incomplete.length ? "incomplete" : legacyProbe ? "unconfirmed" : "complete";

  const data = probe?.data ?? (probeRan ? "probe run (no summary.json)" : "browser run");
  p(`# Live check summary — ${data}`);
  p();
  const statusLine = {
    failed: `**Status: FAILED.** ${[...failures, ...incomplete].join("; ")}.`,
    incomplete: `**Status: INCOMPLETE.** Do not read the figures below as completed measurements. ${incomplete.join("; ")}.`,
    unconfirmed:
      "**Status: UNCONFIRMED (older log format).** All logs parsed, but this probe log (probe@1) predates end markers, so it cannot show that the run or every observation finished. Not a completed measurement.",
    complete: "**Status: complete.** All logs parsed, every run reached its end marker, and measurement coverage is complete.",
  }[status];
  p(statusLine);
  p();
  if (probeRan) {
    p(`- Probe log format: ${probeFormat ?? "not recognised"}`);
    p(`- Probe run: ${probeEnded ? "ended normally (end markers present)" : legacyProbe ? "end not verifiable (older format)" : "**did not end normally, or its end cannot be verified**"}`);
    p(`- Measurement coverage: ${legacyProbe ? "not verifiable (older format)" : coverageGaps.length ? `**incomplete**: ${coverageGaps.join("; ")}` : "complete: every block in the window was observed to a result"}`);
  }
  if (browserRan) p(`- Browser run: ${browserEnded ? "ended normally" : "**interrupted, or its end cannot be verified**"}; format ${browserFormat ?? "older (unlabelled)"}; assertions ${asserts.length - failedAsserts.length} passed, ${failedAsserts.length} failed`);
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
    p(`Probe ${probe?.startedAt ?? pevt[0]?.t ?? "?"} → ${probe?.endedAt ?? "not finished"}${probe?.minutes ? ` (${probe.minutes} min window requested)` : ""}`);
    if (probe?.window) p(`Observation window (after start-up and the rewards sample): ${probe.window.startedAt} → ${probe.window.endedAt}, ${(probe.window.measuredMs / 1000).toFixed(1)} s measured of ${(probe.window.requestedMs / 1000).toFixed(0)} s requested`);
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
    const c3 = probe?.c3;
    if (c3 && c3.push && c3.poll) {
      p(`- WebSocket new_block frames received: ${c3.frames}`);
      p();
      p("| arrivals | unique blocks offered | observed to a result | abandoned | dropped (queue full) | dropped (at deadline) | repeats ignored |");
      p("|---|---|---|---|---|---|---|");
      for (const [k, v] of [
        ["WebSocket push", c3.push],
        ["Polling (socket not open)", c3.poll],
      ])
        p(`| ${k} | ${v.offered} | ${v.completed} | ${v.abandoned} | ${v.droppedQueueFull} | ${v.droppedAtClose} | ${v.duplicates} |`);
    } else
      p(`Push frames logged (c3_push events): ${pevt.filter((e) => e.kind === "c3_push").length}${c3?.pushes != null ? `. The older summary's "pushes" figure (${c3.pushes}) mixes observations with drops, so it is not shown as a push count.` : ""}`);

    p(`## 4. Arrival and enrichment${partial}`);
    const c4 = c4Events;
    const outcomeOf = (e) => e.outcome ?? (num(e.enrichedWithinS) >= 0 ? "enriched" : "unknown");
    const counts = { enriched: 0, not_enriched: 0, incomplete: 0, unknown: 0 };
    for (const e of c4) counts[outcomeOf(e)] = (counts[outcomeOf(e)] ?? 0) + 1;
    const droppedFull = pevt.filter((e) => e.kind === "c4_dropped");
    const drain = pevt.find((e) => e.kind === "drain");
    const windowEnd = pevt.find((e) => e.kind === "window_end");
    p(`Observed blocks: ${c4.length}.`);
    p(`- Enriched within the observation: ${counts.enriched}`);
    p(`- Not enriched after all scheduled checks: ${counts.not_enriched}`);
    p(`- Observation incomplete or interrupted: ${counts.incomplete}${counts.unknown ? `; outcome not recorded (older log format): ${counts.unknown}` : ""}`);
    p(`- Dropped, queue full: ${droppedFull.length}; queued but not started at the deadline: ${st?.droppedAtClose?.length ?? "n/a"}; abandoned at the drain limit: ${st?.abandoned ?? "n/a"}`);
    p(`- Arrivals after the window closed (outside the window, not a coverage gap): ${st?.afterClose ?? "n/a"}${Array.isArray(st?.afterCloseArrivals) && st.afterCloseArrivals.length ? ` (${st.afterCloseArrivals.map((a) => `${a.height} ${a.source}`).join(", ")})` : ""}`);
    if (windowEnd && !drain) p(`- **Run ended during the drain**: ${windowEnd.inFlight} observation(s) were in progress and have no result.`);
    if (drain) p(`- Drain: waited ${(drain.waitedMs / 1000).toFixed(1)} s of ${(drain.graceMs / 1000).toFixed(0)} s${drain.timedOut ? `; time limit reached, remaining observations stopped and recorded as incomplete${drain.abandoned ? ` (${drain.abandoned} did not stop and were abandoned)` : ""}` : ""}`);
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
    const cs = probe?.c7Sample;
    if (cs) {
      p(`Sample page: ${cs.requestUrl ?? "(URL not recorded)"} → heights ${cs.top ?? "—"} to ${cs.bottom ?? "—"} (${cs.count} blocks); finalized ${cs.finalized}; ${sampleOk ? "intended range (starts at finalized, newest first)" : `**not the intended range**: ${samplePageProblems.join("; ") || "no result recorded"}`}${cs.notes?.length ? `; notes: ${cs.notes.join("; ")}` : ""}`);
    } else if (probe) p(declared ? "Sample page: **missing**, no page check recorded." : "Sample page: not checked (older log format).");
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
    const partial = browserEnded ? "" : " (partial: run interrupted or not verified)";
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
        const key = r.host === "rpc.testnet.qms.finance" ? `RPC ${r.rpcMethod ?? ""}` : r.host === "testnet.qmsscan.io" ? `Blockscout ${r.path.split("?")[0].replace(/\/\d+/g, "/{n}")}` : `own origin ${r.path.split("?")[0].replace(/\/\d+/g, "/{n}").slice(0, 60)}`;
        by[key] = (by[key] ?? 0) + 1;
      }
      for (const [k, n] of Object.entries(by).sort((x, y) => y[1] - x[1])) p(`- ${k}: ${n} (${(n / mins).toFixed(1)}/min)`);
    } else if (!browserEnded) p("Steady-state window not reached.");

    p();
    p("Traffic to QMS hosts by tab (HTTP requests and WebSocket connections counted separately):");
    p();
    p("| tab | HTTP requests to QMS | WebSocket connections opened to QMS | WebSocket frames received from QMS |");
    p("|---|---|---|---|");
    const tabs = [...new Set([...breq.map((r) => r.tab), ...bevt.filter((e) => e.tab).map((e) => e.tab)])].filter(Boolean).sort();
    // Sockets are classified by URL, connections and frames alike. Close events in older logs
    // carry no URL: their frames count only if the tab has recorded opens and all were to QMS. With mixed opens, or none, they are unknown.
    const qmsSocket = (e) => isQmsUrl(e.url, synthetic);
    for (const t of tabs) {
      const opened = bevt.filter((e) => e.kind === "websocket_open" && e.tab === t);
      const closed = bevt.filter((e) => e.kind === "websocket_close" && e.tab === t);
      const legacyAll = opened.length > 0 && opened.every(qmsSocket);
      const legacyNone = opened.length > 0 && !opened.some(qmsSocket);
      const unknown = closed.some((e) => e.url == null && (!opened.length || (e.frames ?? 0) > 0)) && !legacyAll && !legacyNone;
      const frames = closed.filter((e) => (e.url == null ? legacyAll : qmsSocket(e))).reduce((a, e) => a + (e.frames ?? 0), 0);
      p(`| ${t} | ${breq.filter((r) => r.tab === t && isQmsHost(r.host, synthetic)).length} | ${opened.filter(qmsSocket).length} | ${unknown ? "not separable (older log)" : frames} |`);
    }

    const table = (rows) => {
      p("| assertion | result | detail |");
      p("|---|---|---|");
      for (const a of rows) p(`| ${a.name} | ${a.pass ? "pass" : "**FAIL**"} | ${String(a.detail ?? "").replace(/\|/g, "\\|")} |`);
    };
    const mt = asserts.filter((e) => e.kind === "multitab_assert");
    p();
    p(`## Multi-tab coordination${partial}`);
    if (!mt.length) p("No assertions recorded (log from an older app.mjs, or the run stopped before this section).");
    else table(mt);

    p();
    p(`## Check 8: SIMULATED faults (client-side fault injection)${partial}`);
    p("These faults were injected inside the test browser only. They are not upstream outages and not a real QMS network reset; QMS services were not disturbed.");
    const c8 = asserts.filter((e) => e.kind === "check8_assert");
    if (c8.length) {
      p();
      table(c8);
      p();
    } else p("No check 8 assertions recorded (log from an older app.mjs, or the run stopped before this section).");
    for (const e of bevt.filter((e) => /^(fault_|reset_|blockscout_|rpc_|after_reset)/.test(String(e.kind))))
      p(`- ${e.t} ${e.kind} ${JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => k !== "t" && k !== "kind")))}`);

    p();
    p("## Other browser events");
    for (const e of bevt.filter((e) => !["screenshot", "websocket_new_block", "multitab_assert", "check8_assert"].includes(String(e.kind)) && !/^(fault_|reset_|blockscout_|rpc_|after_reset)/.test(String(e.kind))))
      p(`- ${e.t} ${e.kind} ${JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => k !== "t" && k !== "kind")))}`);
    p(`- WebSocket new_block frames seen in the browser: ${bevt.filter((e) => e.kind === "websocket_new_block").length}`);
    const tabB = breq.filter((r) => r.tab === "B" && isQmsHost(r.host));
    p(`- Follower tab B → QMS hosts: ${tabB.length} requests`);
  }

  if (!probeRan && !browserRan) incomplete.push("no live-check logs found in this directory");
  const finalStatus = !probeRan && !browserRan ? "incomplete" : status;
  return {
    markdown: out.join("\n") + "\n",
    status: finalStatus,
    reasons: [...failures, ...incomplete],
    problems,
    runEnded: { probe: probeRan ? probeEnded : null, browser: browserRan ? browserEnded : null },
    coverage: probeRan ? (legacyProbe ? "unverifiable" : coverageGaps.length ? "incomplete" : "complete") : null,
    probeFormat,
  };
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
    console.error(`analyse: ${r.status.toUpperCase()}: ${r.reasons.join("; ") || "older log format; completion cannot be shown"}`);
    for (const x of r.problems.filter(isFatal)) console.error(`  ${x.file}:${x.line}: ${x.kind}: ${x.message}`);
    process.exit(r.status === "unconfirmed" ? 3 : 2);
  }
}
