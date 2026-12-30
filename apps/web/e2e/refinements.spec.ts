import { expect, test, type Page } from "@playwright/test";
import { resetControls, axe, interactive } from "./helpers";

test.beforeEach(async () => resetControls());

/** Network requests a page sends to the stand-in for polling and backfill. */
function pollLog(page: Page) {
  const log: string[] = [];
  page.on("request", (r) => {
    const u = r.url();
    if (/127\.0\.0\.1:8599\/(rpc|api\/v2\/(blocks|stats))/.test(u)) log.push(`${new Date().toISOString()} ${r.method()} ${u}`);
  });
  return log;
}
async function hide(page: Page, hidden: boolean) {
  await page.evaluate((h) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}
const role = (p: Page) => p.locator("html").getAttribute("data-poll-role");

test.describe("D5 — multi-tab coordination", () => {
  test("one visible tab leads; followers make no polling requests and show shared data", async ({ context }) => {
    const a = await context.newPage();
    const aLog = pollLog(a);
    await a.goto("/");
    await expect(a.locator("#stream tbody tr")).toHaveCount(12);
    await expect.poll(() => role(a)).toBe("leader");

    const b = await context.newPage();
    const bLog = pollLog(b);
    await b.goto("/");
    await expect.poll(() => role(b)).toBe("follower");
    // Follower fills from the leader's snapshot, without its own requests.
    await expect(b.locator("#stream tbody tr")).toHaveCount(12);
    const before = aLog.length;
    await b.waitForTimeout(15_000);
    expect(bLog, bLog.join("\n")).toEqual([]);
    expect(aLog.length).toBeGreaterThan(before); // the leader kept polling
    // Same head in both tabs.
    const headA = await a.locator("[aria-label='Network status'] a").first().innerText();
    await expect(b.locator("[aria-label='Network status'] a").first()).toHaveText(headA, { timeout: 12_000 });

    // Leader hides → the visible follower takes over; the hidden tab stays paused.
    await hide(a, true);
    await expect.poll(() => role(b), { timeout: 10_000 }).toBe("leader");
    await expect.poll(() => role(a)).toBe("follower");
    await a.waitForTimeout(500);
    const aAfter = aLog.length;
    const bAfter = bLog.length;
    await b.waitForTimeout(12_000);
    expect(aLog.slice(aAfter), "hidden tab made requests").toEqual([]);
    expect(bLog.length).toBeGreaterThan(bAfter);

    // Back to visible: A follows (B keeps the lock) and still makes no requests.
    await hide(a, false);
    await expect.poll(() => role(a)).toBe("follower");

    // Leader closes → A takes over.
    await b.close();
    await expect.poll(() => role(a), { timeout: 10_000 }).toBe("leader");
  });

  test("a tab hidden on its own makes no polling requests", async ({ page }) => {
    const log = pollLog(page);
    await page.goto("/");
    await expect(page.locator("#stream tbody tr")).toHaveCount(12);
    await hide(page, true);
    await page.waitForTimeout(500);
    const n = log.length;
    await page.waitForTimeout(12_000);
    expect(log.slice(n)).toEqual([]);
  });
});

test.describe("D10 — tap-to-open provenance on touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("tapping a sourced figure opens endpoint, field, retrieval time and evidence class", async ({ page }) => {
    await page.goto("/block/179940?tab=rewards");
    expect(await page.evaluate(() => matchMedia("(hover: none) and (pointer: coarse)").matches)).toBe(true);
    await expect(page.getByText("Reward allocation").first()).toBeVisible();
    const trigger = page.locator("dd [aria-haspopup='dialog']").first();
    await interactive(page);
    await trigger.tap();
    const pop = page.getByTestId("tap-popover");
    await expect(pop).toBeVisible();
    await expect(pop).toContainText("GET /api/v2/blocks/{n}");
    await expect(pop).toContainText("reward_breakdown.miner");
    await expect(pop).toContainText(/retrieved \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC/);
    await expect(pop).toContainText("Observed");
    await axe(page, "provenance-popover/mobile");
    await pop.getByRole("button", { name: "Close" }).tap();
    await expect(pop).toBeHidden();
  });

  test("the placeholder badge explains itself on tap with the approved wording", async ({ page }) => {
    await page.goto("/block/179940?tab=rewards");
    // The badge is in the server's HTML; it reacts to a tap only once the page's scripts have run.
    await interactive(page);
    await page.locator("[aria-haspopup='dialog']", { hasText: "Testnet placeholder" }).first().tap();
    await expect(page.getByTestId("tap-popover")).toHaveText(/Testnet 2 reward values are placeholder testing parameters and carry no monetary value\./);
  });
});
