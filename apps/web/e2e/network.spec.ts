import { expect, test, type Page } from "@playwright/test";
import { axe, control, interactive, resetControls, setTheme } from "./helpers";

/** Rewards and Finality pages through the real app. SYNTHETIC: the QMS services are the local stand-in. */
test.beforeEach(async () => resetControls());
test.afterAll(async () => resetControls());

const card = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const num = (s: string | null) => Number((s ?? "").replace(/[^\d]/g, ""));
async function sweep(page: Page, label: string) {
  for (const theme of ["dark", "light"] as const) {
    await setTheme(page, theme);
    await axe(page, `${label}/${theme}`);
  }
  for (const width of [360, 390, 768, 900, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label} at ${width} px`).toBeLessThanOrEqual(0);
  }
}

test("Rewards: distribution, fees and an unavailable net issuance; next-block withdrawals match", async ({ page }) => {
  await page.goto("/network/rewards");
  await expect(page).toHaveTitle(/Rewards/);
  await expect(page.getByText("This is reward distribution, not net issuance.")).toBeVisible();
  await expect(page.locator("[data-period]")).toHaveText(/finalized blocks, [\d,]+ to [\d,]+\./);
  const panel = page.locator("#distribution");
  for (const l of ["New block reward", "Proof reward", "Finalization reward", "Burnt reward", "Total paid out", "Total allocated"]) await expect(panel.getByText(l, { exact: true })).toBeVisible();
  await expect(page.locator("#issuance dl > div", { hasText: "Net issuance" }).locator("dd")).toHaveText("Unavailable");
  const rows = page.locator("#recent-rewards tbody tr");
  await expect(rows).toHaveCount(10);
  await expect(rows.getByText("Equal", { exact: true })).toHaveCount(10, { timeout: 20_000 });
  // Exact amounts of one row: paid out is the sum of the three shares.
  const atto = await rows.first().locator("td .num[title*=attoQMS]").evaluateAll((els) => els.map((e) => e.getAttribute("title")!.split(" ")[0]!.replace(/,/g, "")));
  expect(atto).toHaveLength(5);
  expect(BigInt(atto[0]!) + BigInt(atto[1]!) + BigInt(atto[2]!)).toBe(BigInt(atto[3]!));
  await sweep(page, "rewards");
});

test("the block page no longer calls paid-out rewards net issuance", async ({ page }) => {
  await page.goto("/block/179949?tab=rewards");
  await expect(page.getByText("Paid-out allocation")).toBeVisible();
  await expect(page.getByText(/issuance/i)).toHaveCount(0);
});

/** Retry asks the source again. Pressed while the source is still down: once it is back the page recovers by itself and removes the button, perhaps before a click lands. */
async function retryWhileDown(page: Page, path: string) {
  const asked = page.waitForRequest((r) => r.url().includes(path), { timeout: 5_000 });
  await page.getByRole("button", { name: "Retry" }).click();
  await asked;
}

test("Rewards during a Blockscout outage: says so, keeps the last figures, recovers", async ({ page }) => {
  await control("blockscout=down");
  await page.goto("/network/rewards");
  await expect(page.getByText(/^Unavailable · Blockscout/)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#distribution")).toHaveCount(0);
  await retryWhileDown(page, "/api/v2/blocks");
  await expect(page.getByText(/^Unavailable · Blockscout/)).toBeVisible();
  await control("blockscout=up");
  await expect(page.locator("#distribution")).toBeVisible({ timeout: 30_000 });
  await control("blockscout=down");
  await expect(page.getByText(/figures below are from the last successful read/)).toBeVisible({ timeout: 45_000 });
  await expect(page.locator("#distribution")).toBeVisible();
});

test("Finality: head, safe and finalized are separate, with distances and waiting blocks", async ({ page }) => {
  await control("safe=ahead");
  await page.goto("/network/finality");
  await expect(card(page, "Finalized").getByText(/behind the head/)).toBeVisible();
  const [head, safe, fin] = await Promise.all(["Head", "Safe", "Finalized"].map(async (n) => num(await card(page, n).locator(".display").textContent())));
  expect(safe).toBe(fin! + 1);
  expect(head!).toBeGreaterThanOrEqual(safe!);
  await expect(page.locator("#awaiting li").first()).toBeVisible();
  await expect(page.getByText("Safe and finalized are the same height in this reading.")).toHaveCount(0);
  await expect(page.locator("#sources dl > div", { hasText: "Blockscout" }).locator("dd")).toHaveText(/[\d,]+ read/, { timeout: 15_000 });
  await sweep(page, "finality");
  await control("safe=ok");
  await expect(page.getByText("Safe and finalized are the same height in this reading.")).toBeVisible({ timeout: 25_000 });
});

test("Finality: a tag RPC does not answer is unavailable; the others stay", async ({ page }) => {
  await control("safe=down");
  await page.goto("/network/finality");
  await expect(card(page, "Safe").getByText("Unavailable", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(card(page, "Finalized").locator(".display")).toBeVisible();
  await control("safe=ok&finstuck=1");
  await expect(card(page, "Finalized").getByText("Unavailable", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(card(page, "Head").locator(".display")).toBeVisible();
  await expect(page.locator("#awaiting").getByText(/^Unavailable:/)).toBeVisible();
});

test("Finality: when RPC stops, the last heights are marked out of date and distances go", async ({ page }) => {
  await page.goto("/network/finality");
  await expect(card(page, "Finalized").locator(".display")).toBeVisible();
  await control("rpc=down");
  await expect(page.getByText(/The heights below are out of date/)).toBeVisible({ timeout: 60_000 });
  await expect(card(page, "Finalized").locator(".display")).toBeVisible();
  await expect(card(page, "Finalized").getByText(/behind the head|At the head/)).toHaveCount(0);
  await retryWhileDown(page, "/rpc");
  await expect(page.getByText(/The heights below are out of date/)).toBeVisible();
  await control("rpc=up");
  await expect(page.getByText(/The heights below are out of date/)).toHaveCount(0, { timeout: 30_000 });
});

test("after a network reset neither page shows data", async ({ page }) => {
  await control("reset=1");
  for (const path of ["/network/rewards", "/network/finality"]) {
    await page.goto(path);
    await expect(page.getByText("Unavailable: the network was restarted, and this explorer is not configured for the new one.")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#distribution, #heights, #lag")).toHaveCount(0);
  }
});

test("reached from the menu, Overview, search and the phone tab bar", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Primary" });
  await nav.getByRole("link", { name: "Rewards" }).click();
  await expect(page).toHaveURL(/\/network\/rewards$/);
  await nav.getByRole("link", { name: "Finality" }).click();
  await expect(page).toHaveURL(/\/network\/finality$/);
  await page.goto("/");
  await page.getByRole("link", { name: "More about reward allocation" }).click();
  await expect(page).toHaveURL(/\/network\/rewards$/);
  await interactive(page);
  await page.keyboard.press("Control+k");
  await page.getByRole("option", { name: "Finality" }).click();
  await expect(page).toHaveURL(/\/network\/finality$/);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Rewards" }).click();
  await expect(page).toHaveURL(/\/network\/rewards$/);
});
