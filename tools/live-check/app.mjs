#!/usr/bin/env node
/**
 * Live browser run of the explorer against QMS Testnet 2 (read-only).
 * Prerequisite: the web app built WITHOUT the stand-in flag and started with
 *   NODE_USE_ENV_PROXY=1 next start -p 3100 -H 127.0.0.1
 *
 *   node tools/live-check/app.mjs --out live-results/<run>
 *
 * Records every browser request (time, method, host, path, status) and takes
 * screenshots. Check 8 uses client-side fault injection on live traffic:
 *  - Blockscout outage: requests to testnet.qmsscan.io/api/v2 are aborted in
 *    the browser for 60 s, then restored;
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
const QMS = /(rpc\.testnet\.qms\.finance|testnet\.qmsscan\.io)/;
let wsOpened = 0;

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

// ---------------------------------------------------------------- B. multi-tab on live
const b = await ctx.newPage();
instrument(b, "B");
const bStart = Date.now();
await b.goto(`${BASE}/`);
await sleep(30_000);
event("multitab", { roleA: await role(a), roleB: await role(b), bRequestsToQms: "see browser-requests.jsonl tab=B" , bSeconds: Math.round((Date.now() - bStart) / 1000) });
await b.close();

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

// ---------------------------------------------------------------- D. check 8: outage, recovery, reset (fault injection in the browser)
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
await ctx.route(/testnet\.qmsscan\.io\/api\/v2\//, (r) => r.abort("connectionrefused"));
// Also refuse the Blockscout socket: new connections never reach the server, and the open one is closed by a reload.
let wsBlocked = true;
await ctx.routeWebSocket(/testnet\.qmsscan\.io/, (ws) => (wsBlocked ? ws.close({ code: 1011, reason: "fault injection" }) : ws.connectToServer()));
await a.reload();
event("fault_on", { target: "Blockscout REST and WebSocket (browser-side)" });
const bsDown = await waitHealth("Blockscout", "unavailable", 45_000);
event("blockscout_marked_unavailable_after_s", { s: bsDown });
await sleep(15_000);
await shot(a, "live-outage-blockscout");
await a.goto(`${BASE}/block/${H ?? 1}`);
await sleep(4_000);
await shot(a, "live-outage-blockscout-block-page");
await a.goto(`${BASE}/`);
await sleep(3_000);
await ctx.unroute(/testnet\.qmsscan\.io\/api\/v2\//);
wsBlocked = false; // later socket connections pass straight through to Blockscout
event("fault_off", { target: "Blockscout REST and WebSocket" });
const bsUp = await waitHealth("Blockscout", "responding", 60_000);
event("blockscout_recovered_after_s", { s: bsUp });
await sleep(8_000);
await shot(a, "live-recovered-blockscout");

// RPC outage
await ctx.route(/rpc\.testnet\.qms\.finance/, (r) => r.abort("connectionrefused"));
event("fault_on", { target: "RPC (browser-side abort)" });
const rpcDown = await waitHealth("RPC", "unavailable", 45_000);
event("rpc_marked_unavailable_after_s", { s: rpcDown });
await sleep(10_000);
await shot(a, "live-outage-rpc");
await ctx.unroute(/rpc\.testnet\.qms\.finance/);
event("fault_off", { target: "RPC" });
const rpcUp = await waitHealth("RPC", "responding", 60_000);
event("rpc_recovered_after_s", { s: rpcUp });

// Network reset: rewrite the genesis block hash in RPC responses (browser only).
const FAKE = "0x" + "ab".repeat(32);
await ctx.route(/rpc\.testnet\.qms\.finance/, async (route) => {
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
  event("reset_injected", { method: "eth_getBlockByNumber(0x0)" });
  await route.fulfill({ response: res, json: Array.isArray(json) ? json.map(patch) : patch(json) });
});
await a.reload();
const resetShown = await a.getByText("Network restarted.").waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
event("reset_notice_shown", { shown: resetShown });
await sleep(3_000);
await shot(a, "live-network-reset");
await ctx.unroute(/rpc\.testnet\.qms\.finance/);
await a.reload();
await sleep(8_000);
event("after_reset_cleared", { noticeGone: !(await a.getByText("Network restarted.").isVisible().catch(() => false)) });

// ---------------------------------------------------------------- E. steady-state request budget (one tab, 3 min, live)
const steadyFrom = iso();
event("steady_state_start");
await sleep(180_000);
event("steady_state_end", { from: steadyFrom });

writeFileSync(join(OUT, "browser-done.json"), JSON.stringify({ endedAt: iso(), detailHeight: H }, null, 2));
await browser.close();
console.log(`wrote ${OUT}`);
