#!/usr/bin/env node
/**
 * Live check of the Rewards and Finality pages, read-only. Compares what a
 * running explorer shows with values read here directly from QMS.
 *
 *   NODE_USE_ENV_PROXY=1 node tools/live-check/network.mjs --url http://127.0.0.1:3100 --out live-results/x
 *
 * Rewards: the six totals and both fee totals are recomputed over the block
 * range the page names (up to 10 Blockscout pages) and must be equal to the
 * last attoQMS. Finality: head, safe and finalized are read directly just
 * before and just after the page is read, and the page must lie between.
 * Exit code: 0 all passed, 1 otherwise. A stand-in build fails.
 */
import { chromium } from "../../node_modules/playwright/index.mjs";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RPC = "https://rpc.testnet.qms.finance";
const API = "https://testnet.qmsscan.io/api/v2";
const GENESIS = "0xd6cc3645464c52b28689279443579352b41211474f0ed14b1fb9115b341cc8dc";
const arg = (k) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : "";
};
const base = arg("url").replace(/\/+$/, "");
const out = arg("out");
if (!/^https?:\/\//.test(base) || !out) {
  console.error("network: --url and --out are required");
  process.exit(2);
}
const digits = (s) => (s ?? "").replace(/[^\d]/g, "");

async function heights() {
  const call = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
  const body = [call(1, "eth_blockNumber", []), call(2, "eth_getBlockByNumber", ["safe", false]), call(3, "eth_getBlockByNumber", ["finalized", false]), call(4, "eth_getBlockByNumber", ["0x0", false])];
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
  const by = (id) => r.find((x) => x.id === id).result;
  if (by(4).hash.toLowerCase() !== GENESIS) throw new Error(`live genesis ${by(4).hash} is not the configured one`);
  return { head: Number(by(1)), safe: Number(by(2).number), finalized: Number(by(3).number) };
}

/** One Blockscout page. The explorer has just read the same pages from this address, so a rate limit (429) is waited out, up to 4 times. */
async function blockscout(path) {
  for (let tries = 0; ; tries++) {
    const r = await fetch(`${API}${path}`);
    if (r.ok) return r.json();
    if (r.status !== 429 || tries === 4) throw new Error(`Blockscout answered ${r.status}`);
    run.rewards.rateLimited = (run.rewards.rateLimited ?? 0) + 1;
    await new Promise((done) => setTimeout(done, 20_000));
  }
}

/** Totals over [from, to], from Blockscout's list pages. */
async function directTotals(from, to) {
  const t = { count: 0, "New block reward": 0n, "Proof reward": 0n, "Finalization reward": 0n, "Burnt reward": 0n, "Total paid out": 0n, "Total allocated": 0n, "Burnt fees (base fee)": 0n, "Priority fees (tips)": 0n };
  let next = { block_number: to + 1, items_count: 50 };
  for (let page = 0; next && next.block_number > from && page < 15; page++) {
    const j = await blockscout(`/blocks?${new URLSearchParams(next)}`);
    for (const b of j.items) {
      if (b.height < from || b.height > to || !b.reward_breakdown) continue;
      const [m, p, f, x] = ["miner", "finalization_proof", "finalization", "burnt"].map((k) => BigInt(b.reward_breakdown[k]));
      t.count++;
      t["New block reward"] += m;
      t["Proof reward"] += p;
      t["Finalization reward"] += f;
      t["Burnt reward"] += x;
      t["Total paid out"] += m + p + f;
      t["Total allocated"] += m + p + f + x;
      t["Burnt fees (base fee)"] += BigInt(b.burnt_fees);
      t["Priority fees (tips)"] += BigInt(b.priority_fee);
    }
    next = j.next_page_params;
  }
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, String(v)]));
}

mkdirSync(out, { recursive: true });
const run = {
  format: "qms-live-check/network@1",
  data: "LIVE",
  target: ["127.0.0.1", "localhost"].includes(new URL(base).hostname) ? "local build" : "deployment",
  url: base,
  toolCommit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: import.meta.dirname }).toString().trim(),
  startedAt: new Date().toISOString(),
  rewards: { pass: false },
  finality: { pass: false },
};
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: "127.0.0.1,localhost" } : undefined;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", ...(proxy ? { proxy } : {}) });
const page = await browser.newPage({ viewport: { width: 1280, height: 1200 } });

async function step(name, fn) {
  try {
    await fn(run[name]);
  } catch (e) {
    run[name].pass = false;
    run[name].error = e instanceof Error ? e.message : String(e);
  }
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true }).catch(() => {});
  console.log(`${run[name].pass ? "PASS" : "FAIL"} ${name} ${run[name].error ?? ""}`);
}

await step("finality", async (r) => {
  await page.goto(`${base}/network/finality`);
  await page.locator("#heights .display").nth(2).waitFor({ timeout: 60_000 });
  if (await page.getByText("Synthetic data.").count()) throw new Error("the page is a stand-in build, not live");
  await page.locator("#sources dl > div", { hasText: "Blockscout" }).getByText(/read .* ago/).waitFor({ timeout: 40_000 });
  r.before = await heights();
  // Wait for a reading newer than the direct one.
  await page.waitForResponse((x) => x.url().startsWith(RPC) && (x.request().postData() ?? "").includes('"safe"'), { timeout: 30_000 });
  await page.waitForTimeout(500);
  r.shown = Object.fromEntries(await Promise.all(["Head", "Safe", "Finalized"].map(async (n) => [n.toLowerCase(), Number(digits(await page.getByRole("region", { name: n, exact: true }).locator(".display").textContent()))])));
  r.sources = await page.locator("#sources dl").innerText();
  r.after = await heights();
  r.pass = ["head", "safe", "finalized"].every((k) => r.before[k] <= r.shown[k] && r.shown[k] <= r.after[k]);
});

await step("rewards", async (r) => {
  await page.goto(`${base}/network/rewards`);
  const period = page.locator("[data-period]");
  await period.waitFor({ timeout: 60_000 });
  await page.waitForFunction(() => !/still loading/.test(document.querySelector("[data-period]")?.textContent ?? "still loading"), null, { timeout: 90_000 });
  await page.waitForFunction(() => !/Checking/.test(document.querySelector("#recent-rewards")?.textContent ?? "Checking"), null, { timeout: 30_000 });
  // One synchronous read, so the range and the totals belong together.
  const shown = await page.evaluate(() => {
    const rows = [...document.querySelectorAll("#distribution dl > div, #issuance dl > div")];
    return {
      period: document.querySelector("[data-period]").textContent,
      totals: Object.fromEntries(rows.map((d) => [d.querySelector("dt").childNodes[0].textContent.trim(), d.querySelector("dd [title*=attoQMS]")?.getAttribute("title").split(" ")[0].replaceAll(",", "") ?? d.querySelector("dd").textContent])),
      withdrawals: [...document.querySelectorAll("#recent-rewards tbody tr")].map((x) => `${x.querySelector("a").textContent}: ${x.lastElementChild.textContent}`),
    };
  });
  const [, count, from, to] = /([\d,]+) finalized blocks, ([\d,]+) to ([\d,]+)\./.exec(shown.period).map(digits).map(Number);
  Object.assign(r, shown);
  r.direct = await directTotals(from, to);
  r.netIssuance = shown.totals["Net issuance"];
  const keys = Object.keys(r.direct).filter((k) => k !== "count");
  r.equal = keys.filter((k) => shown.totals[k] === r.direct[k]).length;
  r.compared = keys.length;
  r.pass = Number(r.direct.count) === count && r.equal === r.compared && r.netIssuance === "Unavailable";
});

await browser.close();
run.endedAt = new Date().toISOString();
run.pass = run.rewards.pass && run.finality.pass;
writeFileSync(join(out, "network.json"), JSON.stringify(run, null, 2) + "\n");
process.exit(run.pass ? 0 : 1);
