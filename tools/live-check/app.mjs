#!/usr/bin/env node
/**
 * Live browser run of the explorer against QMS Testnet 2 (read-only).
 * Prerequisite: the web app built WITHOUT the stand-in flag and started with
 *   NODE_USE_ENV_PROXY=1 next start -p 3100 -H 127.0.0.1
 *
 *   node tools/live-check/app.mjs --out live-results/<run>
 *
 * Records every browser request (time, method, host, path, status) and takes
 * screenshots.
 *
 * Multi-tab coordination is asserted (multitab_assert events): one leader,
 * a silent follower, a polling leader, handover on hide and on close. The
 * run exits with code 1 if any assertion fails.
 *
 * Check 8 is SIMULATED, by client-side fault injection on live traffic. These
 * are not upstream outages and not a real QMS network reset:
 *  - Blockscout outage: REST requests to testnet.qmsscan.io/api/v2 and the
 *    socket are refused in the browser for 60 s, then restored;
 *  - RPC outage: requests to rpc.testnet.qms.finance aborted for 30 s;
 *  - network reset: the genesis block's hash in the RPC response is rewritten
 *    in the browser only, as a restarted testnet would present it.
 * Nothing is sent to QMS beyond ordinary reads.
 */
import { chromium } from "../../node_modules/playwright/index.mjs";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const OUT = arg("out", join("live-results", new Date().toISOString().replace(/[:.]/g, "-")));
const SHOTS = join(OUT, "screenshots");
mkdirSync(SHOTS, { recursive: true });
const BASE = arg("base", "http://127.0.0.1:3100");
const LOG = join(OUT, "browser-requests.jsonl");
const EVT = join(OUT, "browser-events.jsonl");
const iso = () => new Date().toISOString();
const event = (kind, data = {}) => {
  appendFileSync(EVT, JSON.stringify({ t: iso(), kind, ...data }) + "\n");
  console.log(iso(), kind, JSON.stringify(data).slice(0, 200));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** --standin: point every check at the local synthetic stand-in (results are SYNTHETIC, for testing this script). */
const STANDIN = process.argv.includes("--standin");
const HOSTS = STANDIN
  ? { qms: /127\.0\.0\.1:8599/, blockscoutRest: /127\.0\.0\.1:8599\/api\/v2\//, blockscoutSocket: /127\.0\.0\.1:8599\/socket/, rpc: /127\.0\.0\.1:8599\/rpc/ }
  : { qms: /(rpc\.testnet\.qms\.finance|testnet\.qmsscan\.io)/, blockscoutRest: /testnet\.qmsscan\.io\/api\/v2\//, blockscoutSocket: /testnet\.qmsscan\.io/, rpc: /rpc\.testnet\.qms\.finance/ };
const QMS = HOSTS.qms;
let wsOpened = 0;
/** Times (ms) of each tab's requests to QMS hosts, for the multi-tab assertions. */
const qmsLog = {};
const qmsSince = (tab, t0, t1 = Date.now()) => (qmsLog[tab] ?? []).filter((t) => t >= t0 && t <= t1).length;
const assertions = [];
function check(name, pass, detail) {
  assertions.push({ name, pass, detail });
  event("multitab_assert", { name, pass, detail });
}
/** Overrides the page's visibility, as a hidden tab would report it. */
const setHidden = (page, hidden) =>
  page.evaluate((h) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
async function waitRole(page, want, ms = 12_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if ((await role(page)) === want) return Math.round((Date.now() - t0) / 100) / 10;
    await sleep(250);
  }
  return null;
}

const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: "127.0.0.1,localhost" } : undefined;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", ...(proxy ? { proxy } : {}) });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });

function instrument(page, tab) {
  page.on("request", (r) => {
    let rpcMethod;
    try {
      const b = r.postDataJSON();
      rpcMethod = Array.isArray(b) ? b.map((x) => x.method).join(",") : b?.method;
    } catch {}
    const u = new URL(r.url());
    page.__req = (page.__req ?? 0) + 1;
    if (QMS.test(u.host)) (qmsLog[tab] ??= []).push(Date.now());
    r.__t = Date.now();
    r.__rec = { t: iso(), tab, method: r.method(), host: u.host, path: u.pathname + u.search, rpcMethod };
  });
  page.on("requestfinished", async (r) => {
    const res = await r.response().catch(() => null);
    appendFileSync(LOG, JSON.stringify({ ...r.__rec, status: res?.status() ?? null, ms: Date.now() - r.__t }) + "\n");
  });
  page.on("requestfailed", (r) => appendFileSync(LOG, JSON.stringify({ ...r.__rec, failed: r.failure()?.errorText ?? "failed", ms: Date.now() - r.__t }) + "\n"));
  page.on("websocket", (ws) => {
    wsOpened++;
    event("websocket_open", { tab, url: ws.url() });
    let frames = 0;
    ws.on("framereceived", (f) => {
      frames++;
      const s = String(f.payload);
      if (s.includes("new_block")) event("websocket_new_block", { tab, payload: s.slice(0, 160) });
    });
    ws.on("close", () => event("websocket_close", { tab, frames }));
  });
  page.on("pageerror", (e) => event("pageerror", { tab, message: e.message }));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && event("console_error", { tab, text: m.text().slice(0, 300) }));
}
const shot = async (page, name, full = true) => {
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: full });
  event("screenshot", { name });
};
const role = (p) => p.locator("html").getAttribute("data-poll-role");
const text = (p, sel) => p.locator(sel).first().innerText().catch(() => null);

// ---------------------------------------------------------------- A. normal operation (live)
const a = await ctx.newPage();
instrument(a, "A");
await a.goto(`${BASE}/`);
event("run", { data: STANDIN ? "SYNTHETIC (local stand-in): tests this script, not QMS" : "LIVE (QMS Testnet 2)" });
event("overview_loaded");
await a.getByText(/Last 500 blocks/).first().waitFor({ timeout: 120_000 }).catch(() => event("window_not_full_in_120s"));
event("window", { caption: await text(a, "text=/Last \\d+ blocks/"), role: await role(a), websocketsOpened: wsOpened });
await sleep(5_000);
await shot(a, "live-overview-1440");
const fin = Number(String(await text(a, "[aria-label='Network status'] a >> nth=1")).replace(/,/g, ""));
const H = Number.isFinite(fin) && fin > 10 ? fin - 3 : null;
event("finalized_seen_in_ui", { finalized: fin, detailHeight: H });

await a.goto(`${BASE}/blocks`);
await sleep(4_000);
await shot(a, "live-blocks-1440", false);
if (H) {
  for (const tab of ["overview", "mining", "rewards", "transactions"]) {
    await a.goto(`${BASE}/block/${H}${tab === "overview" ? "" : `?tab=${tab}`}`);
    await sleep(5_000);
    await shot(a, `live-block-${tab}-1440`);
  }
  // The cross-checks live on the Overview tab; the loop above ends on Transactions.
  await a.goto(`${BASE}/block/${H}`);
  await a.getByText("Cross-checks").first().waitFor({ timeout: 15_000 }).catch(() => {});
  await sleep(3_000);
  // Match the badge every check row carries, not its label, so new or renamed checks are recorded too.
  const checks = await a.locator("li", { hasText: /Hard check|Diagnostic/ }).allInnerTexts().catch(() => []);
  event("block_page_checks", { height: H, checks });
}
await a.goto(`${BASE}/`);
await sleep(3_000);

// ---------------------------------------------------------------- B. multi-tab coordination on live (asserted)
// One visible tab leads and polls QMS; others follow and send nothing to QMS for polling.
// Leadership moves when the leader is hidden or closed. Results: multitab_assert events.
{
  const b = await ctx.newPage();
  instrument(b, "B");
  await b.goto(`${BASE}/`);
  await waitRole(b, "follower");
  await sleep(5_000); // let roles settle and B's snapshot arrive
  const roles = [await role(a), await role(b)];
  check("exactly one leader among the two visible tabs", roles.filter((r) => r === "leader").length === 1, `A ${roles[0]}, B ${roles[1]}`);

  const w0 = Date.now();
  await sleep(30_000);
  const bReq = qmsSince("B", w0);
  const aReq = qmsSince("A", w0);
  check("follower sends no requests to QMS hosts (30 s)", bReq === 0, `B made ${bReq}`);
  check("leader keeps polling QMS (30 s)", aReq > 0, `A made ${aReq}`);

  // Leader hidden → the visible follower takes over; the hidden tab goes quiet.
  await setHidden(a, true);
  const tookOver = await waitRole(b, "leader");
  check("hidden leader: the visible tab takes over within 12 s", tookOver != null, tookOver != null ? `after ${tookOver} s` : `B still ${await role(b)}`);
  check("hidden leader steps down", (await role(a)) === "follower", `A ${await role(a)}`);
  await sleep(1_000);
  const h0 = Date.now();
  await sleep(20_000);
  const aHidden = qmsSince("A", h0);
  const bNew = qmsSince("B", h0);
  check("hidden tab sends no requests to QMS hosts (20 s)", aHidden === 0, `A made ${aHidden}`);
  check("new leader polls QMS (20 s)", bNew > 0, `B made ${bNew}`);

  // Visible again: A follows; still exactly one leader.
  await setHidden(a, false);
  await sleep(3_000);
  const roles2 = [await role(a), await role(b)];
  check("after A is visible again: exactly one leader", roles2.filter((r) => r === "leader").length === 1, `A ${roles2[0]}, B ${roles2[1]}`);

  // Leader closes → A takes over.
  await b.close();
  const back = await waitRole(a, "leader");
  check("leader closed: the remaining tab takes over within 12 s", back != null, back != null ? `after ${back} s` : `A still ${await role(a)}`);
  event("multitab", { passed: assertions.filter((x) => x.pass).length, failed: assertions.filter((x) => !x.pass).length });
}

// ---------------------------------------------------------------- C. responsive (live)
for (const [w, h, name] of [
  [1024, 900, "tablet-1024"],
  [390, 844, "mobile-390"],
]) {
  await a.setViewportSize({ width: w, height: h });
  await a.goto(`${BASE}/`);
  await sleep(6_000);
  await shot(a, `live-overview-${name}`, name !== "mobile-390");
  if (H) {
    await a.goto(`${BASE}/block/${H}?tab=rewards`);
    await sleep(4_000);
    await shot(a, `live-block-rewards-${name}`, false);
  }
}
await a.setViewportSize({ width: 1440, height: 1000 });
await a.goto(`${BASE}/`);
await sleep(5_000);

// ---------------------------------------------------------------- D. check 8: SIMULATED outage, recovery and network reset
// Client-side fault injection only: requests are refused or rewritten inside this test browser.
// These are not upstream outages and not a real QMS network reset; QMS is never disturbed.
async function waitHealth(label, state, ms) {
  const t0 = Date.now();
  const sel = `[aria-label="${label} ${state}"]`;
  try {
    await a.locator(sel).first().waitFor({ state: "attached", timeout: ms });
    return Math.round((Date.now() - t0) / 100) / 10;
  } catch {
    return null;
  }
}
// Blockscout REST outage
await ctx.route(HOSTS.blockscoutRest, (r) => r.abort("connectionrefused"));
// Also refuse the Blockscout socket: new connections never reach the server, and the open one is closed by a reload.
let wsBlocked = true;
await ctx.routeWebSocket(HOSTS.blockscoutSocket, (ws) => (wsBlocked ? ws.close({ code: 1011, reason: "fault injection" }) : ws.connectToServer()));
await a.reload();
event("fault_on", { target: "Blockscout REST and WebSocket", simulated: true, method: "client-side fault injection in the test browser" });
const bsDown = await waitHealth("Blockscout", "unavailable", 45_000);
event("blockscout_marked_unavailable_after_s", { s: bsDown });
await sleep(15_000);
await shot(a, "live-outage-blockscout");
await a.goto(`${BASE}/block/${H ?? 1}`);
await sleep(4_000);
await shot(a, "live-outage-blockscout-block-page");
await a.goto(`${BASE}/`);
await sleep(3_000);
await ctx.unroute(HOSTS.blockscoutRest);
wsBlocked = false; // later socket connections pass straight through to Blockscout
event("fault_off", { target: "Blockscout REST and WebSocket", simulated: true });
const bsUp = await waitHealth("Blockscout", "responding", 60_000);
event("blockscout_recovered_after_s", { s: bsUp });
await sleep(8_000);
await shot(a, "live-recovered-blockscout");

// RPC outage
await ctx.route(HOSTS.rpc, (r) => r.abort("connectionrefused"));
event("fault_on", { target: "RPC", simulated: true, method: "client-side fault injection in the test browser" });
const rpcDown = await waitHealth("RPC", "unavailable", 45_000);
event("rpc_marked_unavailable_after_s", { s: rpcDown });
await sleep(10_000);
await shot(a, "live-outage-rpc");
await ctx.unroute(HOSTS.rpc);
event("fault_off", { target: "RPC", simulated: true });
const rpcUp = await waitHealth("RPC", "responding", 60_000);
event("rpc_recovered_after_s", { s: rpcUp });

// Network reset: rewrite the genesis block hash in RPC responses (browser only).
const FAKE = "0x" + "ab".repeat(32);
await ctx.route(HOSTS.rpc, async (route) => {
  const req = route.request();
  let body;
  try {
    body = req.postDataJSON();
  } catch {}
  const isGenesis = (x) => x?.method === "eth_getBlockByNumber" && (x.params?.[0] === "0x0" || x.params?.[0] === "earliest");
  const hit = Array.isArray(body) ? body.some(isGenesis) : isGenesis(body);
  if (!hit) return route.continue();
  const res = await route.fetch();
  const json = await res.json();
  const patch = (o) => (o?.result?.hash ? { ...o, result: { ...o.result, hash: FAKE } } : o);
  event("reset_injected", { simulated: true, method: "genesis hash rewritten in the browser's copy of eth_getBlockByNumber(0x0); not a real QMS network reset" });
  await route.fulfill({ response: res, json: Array.isArray(json) ? json.map(patch) : patch(json) });
});
await a.reload();
const resetShown = await a.getByText("Network restarted.").waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
event("reset_notice_shown", { shown: resetShown });
await sleep(3_000);
await shot(a, "live-network-reset");
await ctx.unroute(HOSTS.rpc);
await a.reload();
await sleep(8_000);
event("after_reset_cleared", { noticeGone: !(await a.getByText("Network restarted.").isVisible().catch(() => false)) });

// ---------------------------------------------------------------- E. steady-state request budget (one tab, 3 min, live)
const steadyFrom = iso();
event("steady_state_start");
await sleep(180_000);
event("steady_state_end", { from: steadyFrom });

writeFileSync(join(OUT, "browser-done.json"), JSON.stringify({ endedAt: iso(), detailHeight: H, multitab: assertions }, null, 2));
await browser.close();
console.log(`wrote ${OUT}`);
if (assertions.some((x) => !x.pass)) {
  console.error(`multi-tab: ${assertions.filter((x) => !x.pass).length} assertion(s) failed`);
  process.exit(1);
}
