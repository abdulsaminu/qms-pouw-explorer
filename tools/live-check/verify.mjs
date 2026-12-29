#!/usr/bin/env node
/**
 * Live verification check, read-only: opens block pages of a running explorer,
 * clicks "Verify in your browser" and records what the page shows.
 *
 *   node tools/live-check/verify.mjs --url http://127.0.0.1:3100 --out live-results/x [--blocks 180000,190000] [--count 3]
 *
 * With --page qubo it uses the QUBO page instead of the block page, and also
 * compares the 64 coefficients and the range shown with the matrix file
 * downloaded here directly from QMS.
 *
 * Without --blocks it takes --count (1 to 10) heights spaced back from the
 * current finalized block. Each block downloads one matrix (about 4.3 MB).
 *
 * A block passes only if the page says "Objective verified", its reported and
 * recomputed values are equal, and both equal objective_value as read here
 * directly from the QMS service, not through the explorer's proxy.
 * Exit code: 0 all passed, 1 otherwise.
 *
 * `target` in verify.json tells a local build from a deployment. The page must
 * not be a stand-in build: a page with the "Synthetic data" notice fails.
 */
import { chromium } from "../../node_modules/playwright/index.mjs";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const RPC = "https://rpc.testnet.qms.finance";
const QMS = "https://testnet.qmsscan.io";
const GENESIS = "0xd6cc3645464c52b28689279443579352b41211474f0ed14b1fb9115b341cc8dc";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const fail = (m) => {
  console.error(`verify: ${m}`);
  process.exit(2);
};
const base = arg("url", "").replace(/\/+$/, "");
const out = arg("out", "");
const count = Number(arg("count", "3"));
if (!/^https?:\/\//.test(base) || !out) fail("--url and --out are required");
if (!Number.isInteger(count) || count < 1 || count > 10) fail("--count must be 1 to 10");
const view = arg("page", "block");
if (!["block", "qubo"].includes(view)) fail("--page must be block or qubo");
const local = ["127.0.0.1", "localhost"].includes(new URL(base).hostname);

async function rpc(method, params) {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error || j.result == null) throw new Error(`${method}: ${JSON.stringify(j.error ?? null)}`);
  return j.result;
}

const genesis = (await rpc("eth_getBlockByNumber", ["0x0", false])).hash.toLowerCase();
if (genesis !== GENESIS) fail(`live genesis ${genesis} is not the configured one`);
const finalized = Number((await rpc("eth_getBlockByNumber", ["finalized", false])).number);
const blocks = arg("blocks", "")
  ? arg("blocks", "").split(",").map(Number)
  : Array.from({ length: count }, (_, i) => finalized - i * 50);
if (blocks.some((b) => !Number.isSafeInteger(b) || b < 1)) fail("--blocks must be a comma-separated list of heights");

mkdirSync(out, { recursive: true });
const run = {
  format: "qms-live-check/verify@1",
  data: "LIVE",
  target: local ? "local build" : "deployment",
  url: base,
  page: view,
  toolCommit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: import.meta.dirname }).toString().trim(),
  startedAt: new Date().toISOString(),
  genesis,
  finalized,
  blocks: [],
};
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: "127.0.0.1,localhost" } : undefined;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", ...(proxy ? { proxy } : {}) });
const digits = (s) => s.replace(/\u2212/g, "-").replace(/[^\d-]/g, "");

/** Range and first 8 × 8 coefficients, read from the file's text without the explorer's engine. */
async function directMatrix(height) {
  const res = await fetch(`${QMS}/v1/blocks/${height}/qubo/instance`);
  if (!res.ok) throw new Error(`QMS answered ${res.status} for the matrix of ${height}`);
  const [size, ...values] = gunzipSync(Buffer.from(await res.arrayBuffer())).toString("latin1").split("\n").filter((l) => l.trim() && !l.startsWith("%"));
  const n = Number(size.trim().split(/\s+/)[0]);
  const v = values.map((x) => BigInt(x.trim()));
  if (v.length !== (n * (n + 1)) / 2) throw new Error(`matrix of ${height}: ${v.length} values for n = ${n}`);
  const at = (i, j) => v[Math.min(i, j) * n - (Math.min(i, j) * (Math.min(i, j) - 1)) / 2 + Math.abs(i - j)];
  return {
    min: String(v.reduce((a, x) => (x < a ? x : a))),
    max: String(v.reduce((a, x) => (x > a ? x : a))),
    cells: Array.from({ length: 64 }, (_, k) => String(at(Math.floor(k / 8), k % 8))),
  };
}

for (const height of blocks) {
  const rec = { height, pass: false };
  const page = await browser.newPage({ viewport: { width: 1280, height: 1200 } });
  page.on("response", (r) => {
    if (r.url().endsWith("/instance")) rec.download = { status: r.status(), bytes: Number(r.headers()["x-instance-bytes"] ?? 0) || null, cache: r.headers()["x-vercel-cache"] ?? null };
  });
  try {
    const direct = await (await fetch(`${QMS}/v1/blocks/${height}/qubo`)).json();
    rec.reportedByQms = direct.objective_value;
    await page.goto(view === "qubo" ? `${base}/qubo/${height}` : `${base}/block/${height}?tab=mining`);
    const button = page.getByRole("button", { name: "Verify in your browser" });
    await button.waitFor({ timeout: 60_000 });
    if (await page.getByText("Synthetic data.").count()) throw new Error("the page is a stand-in build, not live");
    const t0 = Date.now();
    await button.click();
    await page.locator('[data-verify="done"], [data-verify="failed"]').waitFor({ timeout: 180_000 });
    rec.elapsedMs = Date.now() - t0;
    const panel = page.locator("[data-verify]");
    rec.shown = (await panel.getByRole("status").textContent())?.trim();
    const value = async (label) => {
      const dd = panel.locator("dl > div", { hasText: label }).locator("dd");
      return (await dd.count()) ? digits((await dd.textContent()) ?? "") : null;
    };
    rec.reportedOnPage = await value("Reported");
    rec.recomputedOnPage = await value("Recomputed");
    rec.pass = /Objective verified$/.test(rec.shown ?? "") && rec.reportedOnPage === rec.reportedByQms && rec.recomputedOnPage === rec.reportedByQms;
    if (view === "qubo") {
      const want = await directMatrix(height);
      const area = page.locator("#coefficients");
      const shown = {
        min: digits((await area.locator("dl > div", { hasText: "Smallest" }).locator("dd").textContent()) ?? ""),
        max: digits((await area.locator("dl > div", { hasText: "Largest" }).locator("dd").textContent()) ?? ""),
        cells: (await area.locator("tbody td").allTextContents()).map(digits),
      };
      rec.coefficients = { compared: want.cells.length, equal: want.cells.filter((x, i) => x === shown.cells[i]).length, min: want.min, max: want.max, rangeEqual: want.min === shown.min && want.max === shown.max };
      rec.pass &&= shown.cells.length === want.cells.length && rec.coefficients.equal === want.cells.length && rec.coefficients.rangeEqual;
    }
  } catch (e) {
    rec.pass = false;
    rec.error = e instanceof Error ? e.message : String(e);
  }
  await page.screenshot({ path: join(out, `verify-${height}.png`), fullPage: true }).catch(() => {});
  await page.close();
  run.blocks.push(rec);
  console.log(`${rec.pass ? "PASS" : "FAIL"} ${height} ${rec.shown ?? rec.error} (${rec.elapsedMs ?? "-"} ms)`);
}
await browser.close();
run.endedAt = new Date().toISOString();
run.pass = run.blocks.length > 0 && run.blocks.every((b) => b.pass);
writeFileSync(join(out, "verify.json"), JSON.stringify(run, null, 2) + "\n");
process.exit(run.pass ? 0 : 1);
