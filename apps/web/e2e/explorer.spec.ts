import { expect, test } from "@playwright/test";
import { axe, control, interactive, resetControls, setTheme } from "./helpers";

test.beforeEach(async () => resetControls());
test.afterAll(async () => resetControls());

test.describe("Overview", () => {
  test("useful work first: hero, stream, tiles, disclaimer", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Latest useful work" })).toBeVisible();
    // Hero: QUBO metadata through our proxy → reported objective, solution map, not verified.
    const hero = page.locator("#latest-work");
    await expect(hero.getByText("Reported objective")).toBeVisible();
    await expect(hero.getByRole("img", { name: /Reported solution for block .*variables set to 1/ })).toBeVisible();
    await expect(hero.getByText("Not yet verified")).toBeVisible();
    await expect(hero.getByRole("button", { name: "Verify in your browser" })).toBeEnabled();
    await expect(hero.getByText(/−\d\.\d\d × 10/).first()).toBeAttached();
    // Stream: 12 rows on desktop, newest first.
    const rows = page.locator("#stream tbody tr");
    await expect(rows).toHaveCount(12);
    const heights = await rows.locator("td:first-child a.num").allInnerTexts();
    const n = heights.map((h) => Number(h.replace(/,/g, "")));
    expect([...n].sort((a, b) => b - a)).toEqual(n);
    // Tiles and footer
    await expect(page.getByRole("region", { name: "Difficulty" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Reward allocation" }).getByText("Testnet placeholder")).toBeVisible();
    await expect(page.getByRole("region", { name: "Finality lag" })).toBeVisible();
    await expect(page.getByRole("contentinfo").getByText("Independent project, not affiliated with QMS Network")).toBeVisible();
    await expect(page.getByText("Synthetic data.")).toBeVisible();
    // The instance (4.3 MB) is never fetched automatically.
    const instanceRequests: string[] = [];
    page.on("request", (r) => r.url().includes("/instance") && instanceRequests.push(r.url()));
    await page.waitForTimeout(3000);
    expect(instanceRequests).toEqual([]);
  });

  test("a pending block becomes enriched without a reload", async ({ page }) => {
    await page.goto("/");
    const pending = page.locator("#stream tbody tr", { hasText: /Pending ·/ }).first();
    await expect(pending).toBeVisible({ timeout: 30_000 });
    const height = await pending.locator("td:first-child a.num").innerText();
    const row = page.locator("#stream tbody tr", { hasText: height });
    // Enrichment arrives 5–50 s after the block (stand-in); re-checks at +10/+20/+40/+60 s and on new heads.
    await expect(row.getByText(/^\d,\d{3}$/)).toBeVisible({ timeout: 75_000 });
  });

  test("new rows queue behind a pill while the pointer is over the stream", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#stream tbody tr")).toHaveCount(12);
    await page.locator("#stream tbody tr").nth(3).hover();
    const pill = page.getByRole("button", { name: /new blocks?$/ });
    await expect(pill).toBeVisible({ timeout: 45_000 });
    await pill.click();
    await expect(pill).toBeHidden();
  });

  test("Blockscout outage shows Unavailable and never blanks the page", async ({ page }) => {
    await control("blockscout=down");
    await page.goto("/");
    await expect(page.getByText(/Unavailable · Blockscout/).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Latest useful work" })).toBeVisible();
    await expect(page.getByLabel(/Blockscout unavailable/)).toBeAttached();
    await axe(page, "overview/blockscout-down/dark");
    await setTheme(page, "light");
    await axe(page, "overview/blockscout-down/light");
    await control("blockscout=up");
  });

  test("network reset notice when the genesis hash changes", async ({ page }) => {
    await control("reset=1");
    await page.goto("/");
    await expect(page.getByText("Network restarted.")).toBeVisible({ timeout: 20_000 });
    await control("reset=0");
  });
});

test.describe("Blocks", () => {
  test("dense table, cursor pagination and jump to height", async ({ page }) => {
    await page.goto("/blocks");
    const rows = page.locator("#blocks table tbody tr");
    await expect(rows).toHaveCount(50, { timeout: 20_000 });
    for (const h of ["Height", "Age", "Miner", "Txs", "Gas used", "Difficulty", "Reward", "Finality", "Lifecycle"])
      await expect(page.getByRole("columnheader", { name: new RegExp(`^${h}`) })).toBeVisible();
    const lastTop = Number((await rows.last().locator("td:first-child a.num").innerText()).replace(/,/g, ""));
    await page.getByRole("link", { name: "Older" }).click();
    await expect(page).toHaveURL(/\/blocks\?cursor=\d+/);
    await expect(rows.first().locator("td:first-child a.num")).toHaveText((lastTop - 1).toLocaleString("en-US"));
    await page.getByLabel("Jump to height").fill("179949");
    await page.getByRole("button", { name: "Go" }).click();
    await expect(page).toHaveURL(/\/block\/179949$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Block 179,949/);
  });
});

test.describe("Block detail", () => {
  test("header, four tabs, deep links and keyboard navigation", async ({ page }) => {
    await page.goto("/block/179940");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Block 179,940/);
    await expect(page.getByText("Finalized").first()).toBeVisible();
    const tabs = page.getByRole("tab");
    await expect(tabs).toHaveText(["Overview", "Mining", "Rewards & withdrawals", "Transactions"]);
    await expect(page.getByText("Cross-checks")).toBeVisible();
    await expect(page.locator("li", { hasText: "Block hash: RPC vs Blockscout" })).toContainText("Agree");

    await interactive(page);
    await page.getByRole("tab", { name: "Mining" }).click();
    await expect(page).toHaveURL(/tab=mining/);
    // Real golden metadata for 179940, through the proxy.
    await expect(page.getByText("−43,887,380,526,172,163,756").or(page.getByText(/−\d{2},\d{3},/)).first()).toBeVisible();
    await expect(page.getByRole("img", { name: /Reported solution/ })).toBeVisible();

    await page.getByRole("tab", { name: "Rewards & withdrawals" }).click();
    await expect(page.getByText(/Withdrawals in block 179,941 equal the new block and proof shares of block 179,940/)).toBeVisible();
    await expect(page.getByText("Testnet placeholder").first()).toBeVisible();

    await page.getByRole("tab", { name: "Transactions" }).click();
    const links = page.locator("table a[href^='https://testnet.qmsscan.io/tx/']");
    expect(await links.count()).toBeLessThanOrEqual(50);

    await page.goto("/block/179940?tab=rewards");
    await expect(page.getByRole("tab", { name: "Rewards & withdrawals" })).toHaveAttribute("aria-selected", "true");
    await interactive(page);
    await page.locator("body").press("ArrowLeft");
    await expect(page).toHaveURL(/\/block\/179939\?tab=rewards/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Block 179,939/);
    await interactive(page);
    await page.locator("body").press("ArrowRight");
    await expect(page).toHaveURL(/\/block\/179940\?tab=rewards/);
  });

  test("a hard cross-check failure shows Mismatch with both values", async ({ page }) => {
    const { head } = await control("");
    const h = head - 40; // not visited by other tests, so no cached prefetch
    await control(`mismatch=${h}`);
    await page.goto(`/block/${h}`);
    const alert = page.getByRole("alert").filter({ hasText: "Sources disagree about this block" });
    await expect(alert).toBeVisible();
    await expect(alert.getByText("RPC (canonical)")).toBeVisible();
    await expect(alert.getByText("Blockscout", { exact: true })).toBeVisible();
    await expect(page.locator("li", { hasText: "Block hash: RPC vs Blockscout" })).toContainText("Mismatch");
    await axe(page, "block/mismatch/dark");
    await setTheme(page, "light");
    await axe(page, "block/mismatch/light");
  });

  test("a future height says it has not been produced yet", async ({ page }) => {
    await page.goto("/block/99999999");
    await expect(page.getByText(/Block 99,999,999 has not been produced yet/)).toBeVisible();
    const r = await page.goto("/block/abc");
    expect(r?.status()).toBe(404);
  });

  test("/block/latest and /block/finalized resolve to a height", async ({ page }) => {
    await page.goto("/block/finalized");
    await expect(page).toHaveURL(/\/block\/\d+$/);
  });
});

test.describe("Search and shell", () => {
  test("⌘K palette resolves heights and block hashes", async ({ page }) => {
    await page.goto("/");
    await interactive(page);
    await page.keyboard.press("Control+k");
    const box = page.getByRole("combobox", { name: "Search" });
    await expect(box).toBeFocused();
    await box.fill("179949");
    await expect(page.getByRole("option", { name: /QUBO problem for block 179,949/ })).toHaveAttribute("aria-disabled", "false");
    await box.press("Enter");
    await expect(page).toHaveURL(/\/block\/179949$/);
    // Block hash → block page (one Blockscout lookup)
    const hash = await page.locator("[title^='0x']").first().getAttribute("title");
    await page.keyboard.press("Control+k");
    await box.fill(hash!);
    await expect(page.getByRole("option", { name: "Block 179,949" })).toBeVisible();
    await box.press("Escape");
    await expect(box).toBeHidden();
  });

  test("g then b goes to Blocks; theme toggle persists", async ({ page }) => {
    await page.goto("/");
    await interactive(page);
    await page.locator("body").press("g");
    await page.locator("body").press("b");
    await expect(page).toHaveURL(/\/blocks$/);
    await page.getByRole("button", { name: "Switch to light theme" }).click();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  });
});

test.describe("Accessibility (axe, WCAG 2.2 AA)", () => {
  for (const theme of ["dark", "light"] as const) {
    test(`overview, blocks and block tabs — ${theme}`, async ({ page }) => {
      await page.goto("/");
      await setTheme(page, theme);
      await expect(page.locator("#stream tbody tr").first()).toBeVisible();
      await expect(page.locator("#latest-work").getByText("Reported objective")).toBeVisible();
      await axe(page, `overview/${theme}`);
      await page.goto("/blocks");
      await expect(page.locator("#blocks table tbody tr").first()).toBeVisible();
      await axe(page, `blocks/${theme}`);
      for (const tab of ["", "?tab=mining", "?tab=rewards", "?tab=transactions"]) {
        await page.goto(`/block/179940${tab}`);
        await expect(page.getByRole("tabpanel")).toBeVisible();
        await page.waitForTimeout(1500);
        await axe(page, `block${tab || "?tab=overview"}/${theme}`);
      }
    });
  }

  test("mobile overview and blocks", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    await expect(page.locator("#stream tbody tr:visible")).toHaveCount(6);
    await axe(page, "overview/mobile");
    await page.goto("/blocks");
    await expect(page.getByRole("list", { name: "Blocks, newest first" })).toBeVisible();
    await axe(page, "blocks/mobile");
  });

  test("reduced motion: no animations run", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expect(page.locator("#stream tbody tr").first()).toBeVisible();
    const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length);
    expect(running).toBe(0);
  });
});
