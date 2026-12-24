#!/usr/bin/env node
/** Summarises a live-check run directory into summary.md. Usage: node tools/live-check/analyse.mjs <dir> */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const jsonl = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const probe = existsSync(join(dir, "summary.json")) ? JSON.parse(readFileSync(join(dir, "summary.json"), "utf8")) : null;
const preq = jsonl("requests.jsonl");
const breq = jsonl("browser-requests.jsonl");
const bevt = jsonl("browser-events.jsonl");
const pevt = jsonl("events.jsonl");
const out = [];
const p = (s = "") => out.push(s);
const range = (a) => (a.length ? `min ${Math.min(...a)}, max ${Math.max(...a)}` : "no samples");
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const host = (u) => new URL(u).host;

p(`# Live check summary — ${probe?.data ?? "browser run"}`);
p();
if (probe) {
  p(`Probe ${probe.startedAt} → ${probe.endedAt} (${probe.minutes} min)`);
  p();
  p("## 1. RPC identity");
  p("```json");
  p(JSON.stringify(probe.c1, null, 2));
  p("```");
  p("## 2. Blockscout REST");
  p("```json");
  p(JSON.stringify(probe.c2, null, 2));
  p("```");
  p("## 3. WebSocket");
  p(`Status changes: ${probe.c3.socket.map((s) => `${s.t} ${s.status}`).join("; ") || "none"}; blocks tracked: ${probe.c3.pushes}`);
  p(`Pushes received: ${pevt.filter((e) => e.kind === "c3_push").length}`);
  p("## 4. Arrival and enrichment (seconds after block timestamp)");
  const c4 = pevt.filter((e) => e.kind === "c4_block");
  // null means "not seen": Number(null) is 0, which counted a never-enriched block as enriched at 0 s.
  const num = (v) => (v == null || v === "" ? NaN : Number(v));
  const en = c4.map((e) => num(e.enrichedWithinS)).filter(Number.isFinite);
  const pl = c4.map((e) => num(e.pushLagS)).filter(Number.isFinite);
  p(`Blocks: ${c4.length}; enriched seen: ${en.length}; never enriched within window: ${c4.length - en.length}`);
  p(`Push lag median ${median(pl)} s (${range(pl)})`);
  p(`Enriched by (upper bound) median ${median(en)} s (${range(en)}); RPC/Blockscout hash agreement: ${c4.filter((e) => e.hashAgree === true).length}/${c4.length}`);
  p();
  p("| height | push lag s | last pending s | enriched by s | checks | hash agree |");
  p("|---|---|---|---|---|---|");
  for (const e of c4) p(`| ${e.height} | ${e.pushLagS} | ${e.lastPendingS ?? "—"} | ${e.enrichedWithinS ?? "not within window"} | ${e.checks} | ${e.hashAgree} |`);
  p("## 5. Finality");
  const depths = probe.c5.filter((r) => r.head != null && r.rpcFinalized != null).map((r) => r.head - r.rpcFinalized);
  const bsRows = probe.c5.filter((r) => r.bsFinalityAtRpcFinalized !== undefined);
  p(`Unfinalized depth: median ${median(depths)} (${range(depths)}) over ${depths.length} samples`);
  p(`Blockscout at the RPC finalized height: ${bsRows.map((r) => r.bsFinalityAtRpcFinalized).join(", ")}`);
  p(`Blockscout one above: ${bsRows.map((r) => r.bsFinalityAbove).join(", ")}`);
  const ahead = bsRows.filter((r) => r.bsFinalityAbove === "finalized");
  p(`Blockscout ahead of the RPC tag: ${ahead.length} reads; confirmed by a later RPC reading: ${ahead.filter((r) => r.bsAheadConfirmed === true).length}`);
  p("## 7. Rewards and N+1 withdrawals");
  const c7 = probe.c7 ?? [];
  p(`Blocks: ${c7.length}; reconciliation match ${c7.filter((r) => r.reconciliation === "match").length}, differs ${c7.filter((r) => r.reconciliation === "differs").length}, n/a ${c7.filter((r) => r.reconciliation === "not_available").length}`);
  p("| height | new block | proof | burnt | shares % (m/p/b) | proof incl. | reconciliation | checks |");
  p("|---|---|---|---|---|---|---|---|");
  for (const r of c7) p(`| ${r.height} | ${r.newBlock} | ${r.proof} | ${r.burnt} | ${r.shares ? `${r.shares.miner}/${r.shares.proof}/${r.shares.burnt}` : "—"} | ${r.proofIncluded} | ${r.reconciliation} | ${r.checks.filter((c) => !c.endsWith(":pass")).join(" ") || "all pass"} |`);
  p("## 6. Probe request rates and rate-limit headers");
  const byHost = {};
  for (const r of preq) (byHost[host(r.url)] ??= []).push(r);
  for (const [h, rs] of Object.entries(byHost)) {
    const t0 = Date.parse(rs[0].t);
    const t1 = Date.parse(rs.at(-1).t);
    const min = Math.max(1, (t1 - t0) / 60000);
    const s429 = rs.filter((r) => r.status === 429).length;
    const errs = rs.filter((r) => r.error || (r.status && r.status >= 500)).length;
    const rem = rs.map((r) => r.rl?.remaining).filter((x) => x != null);
    p(`- ${h}: ${rs.length} requests over ${min.toFixed(1)} min = ${(rs.length / min).toFixed(1)}/min; 429s: ${s429}; errors/5xx: ${errs}; x-ratelimit-remaining min ${rem.length ? Math.min(...rem) : "n/a"}, max ${rem.length ? Math.max(...rem) : "n/a"}; latency median ${median(rs.map((r) => r.ms))} ms`);
  }
  const drift = pevt.filter((e) => e.kind === "schema_drift");
  p(`- Schema drift events: ${drift.length}`);
  for (const d of drift.slice(0, 10)) p(`  - ${JSON.stringify(d.d).slice(0, 200)}`);
  const errs = pevt.filter((e) => e.kind === "error");
  p(`- Probe errors: ${errs.length}`);
  for (const e of errs.slice(0, 10)) p(`  - ${e.t} ${e.label}: ${e.error}`);
}

if (breq.length) {
  p();
  p("## Browser run: requests by host and tab");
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
  }
  const tabB = breq.filter((r) => r.tab === "B" && QMSHost(r.host));
  p();
  p(`Follower tab B → QMS hosts: ${tabB.length} requests (${[...new Set(tabB.map((r) => `${r.host}${r.path.split("?")[0]}`))].slice(0, 6).join(", ") || "none"})`);
}
function QMSHost(h) {
  return /rpc\.testnet\.qms\.finance|testnet\.qmsscan\.io/.test(h);
}
if (bevt.length) {
  p();
  p("## Browser events");
  for (const e of bevt.filter((e) => e.kind !== "screenshot" && e.kind !== "websocket_new_block")) p(`- ${e.t} ${e.kind} ${JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => k !== "t" && k !== "kind")))}`);
  p(`- WebSocket new_block frames seen in the browser: ${bevt.filter((e) => e.kind === "websocket_new_block").length}`);
}
writeFileSync(join(dir, "summary.md"), out.join("\n") + "\n");
console.log(out.join("\n"));
