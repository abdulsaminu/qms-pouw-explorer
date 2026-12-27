import { expect, test, type Page } from "@playwright/test";
import { axe, control, resetControls, setTheme } from "./helpers";

/** In-browser verification through the real page and proxy. SYNTHETIC: the QMS services are the local stand-in. */
test.beforeEach(async () => resetControls());
test.afterAll(async () => resetControls());

const panel = (page: Page) => page.locator("[data-verify]");
const verify = (page: Page) => page.getByRole("button", { name: "Verify in your browser" });
/** Fixed heights, one per test: metadata is cached, and positions relative to the moving head can collide. */
const openMining = async (page: Page, h: number) => {
  await page.goto(`/block/${h}?tab=mining`);
  await expect(verify(page)).toBeEnabled();
};

test("a saved real matrix: recomputed on the page, exact values shown", async ({ page }) => {
  const downloads: string[] = [];
  page.on("request", (r) => r.url().includes("/instance") && downloads.push(r.url()));
  await openMining(page, 179940);
  expect(downloads).toEqual([]);
  await verify(page).click();
  await expect(panel(page)).toHaveAttribute("data-verify", "done");
  await expect(panel(page).getByText("Objective verified", { exact: true })).toBeVisible();
  await expect(panel(page).getByText("−46,055,456,035,501,190,195")).toHaveCount(2);
  await expect(panel(page).getByText(/does not verify the mining lottery/)).toBeVisible();
  expect(downloads).toHaveLength(1);
  await panel(page).getByText("Checks", { exact: true }).click();
  await expect(panel(page).locator("li")).toHaveCount(5);
  for (const theme of ["dark", "light"] as const) {
    await setTheme(page, theme);
    await axe(page, `verified/${theme}`);
  }
});

test("Overview stays on the block being checked, then returns to the latest", async ({ page }) => {
  await page.goto("/");
  const hero = page.locator("#latest-work");
  await verify(page).click();
  await expect(hero.getByText("Objective verified").first()).toBeVisible();
  const height = () => hero.locator("a[aria-label^='Block ']").first().innerText();
  const pinned = await height();
  const latest = hero.getByRole("button", { name: "Show the latest block instead" });
  await expect(latest).toBeVisible({ timeout: 60_000 }); // a newer block was finalized meanwhile
  expect(await height()).toBe(pinned);
  await latest.click();
  await expect.poll(height).not.toBe(pinned);
  await expect(hero.getByText("Not yet verified")).toBeVisible();
});

test("a wrong reported objective is a mismatch with the exact difference", async ({ page }) => {
  const h = 180_301;
  await control(`wrongobj=${h}`);
  await openMining(page, h);
  await verify(page).click();
  await expect(panel(page).getByText("Objective mismatch", { exact: true })).toBeVisible();
  await expect(panel(page).getByText("−1", { exact: true })).toBeVisible();
  await axe(page, "mismatch");
});

test("progress and cancel, then a second try succeeds", async ({ page }) => {
  await control("instance=slow");
  await openMining(page, 180_302);
  await verify(page).click();
  await expect(panel(page).getByText(/Downloading and reading the matrix: [1-9][\d.]* MB of 4\.\d MB/)).toBeVisible();
  await expect.poll(async () => Number(await page.getByRole("progressbar").getAttribute("aria-valuenow"))).toBeGreaterThan(20);
  await axe(page, "verifying");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(verify(page)).toBeVisible();
  await control("instance=ok");
  await verify(page).click();
  await expect(panel(page).getByText("Objective verified", { exact: true })).toBeVisible();
});

for (const [mode, text] of [
  ["corrupt", /says nothing about whether the reported objective is right/],
  ["truncate", /The download (was interrupted|ended early)/],
  ["stall", /No data arrived for 20 seconds/],
  ["down", /QUBO service is busy or not responding/],
] as const)
  test(`download fault "${mode}" is explained and can be retried`, async ({ page }) => {
    const h = { corrupt: 180_303, truncate: 180_304, stall: 180_305, down: 180_306 }[mode];
    await control(`instance=${mode}`);
    await openMining(page, h);
    await verify(page).click();
    await expect(panel(page)).toHaveAttribute("data-verify", "failed", { timeout: 60_000 });
    await expect(panel(page).getByText(text).first()).toBeVisible();
    await expect(panel(page).getByText(/Objective (verified|mismatch)/)).toHaveCount(0);
    await control("instance=ok");
    await page.waitForTimeout(3000); // the proxy's upstream budget refills at 1 request per second
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(panel(page).getByText("Objective verified", { exact: true })).toBeVisible({ timeout: 30_000 });
  });

test("a network reset is caught at the click, before any download", async ({ page }) => {
  await openMining(page, 179949);
  await page.waitForTimeout(3000); // let the page's own first genesis check finish
  const downloads: string[] = [];
  page.on("request", (r) => r.url().includes("/instance") && downloads.push(r.url()));
  await control("reset=1");
  await verify(page).click();
  await expect(page.getByText("Network restarted.")).toBeVisible();
  await expect(panel(page).getByText(/Verification is unavailable: the network was restarted/)).toBeVisible();
  expect(downloads).toEqual([]);
});

test("phone-sized screen, processor slowed 6 times: finishes and the page stays responsive", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await openMining(page, 179940);
  await page.waitForTimeout(2000);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  await page.evaluate(() => {
    const w = window as unknown as { gaps: number[] };
    w.gaps = [];
    let last = performance.now();
    const tick = () => {
      const t = performance.now();
      w.gaps.push(t - last);
      last = t;
      setTimeout(tick, 0);
    };
    tick();
  });
  const t0 = Date.now();
  await verify(page).tap();
  await expect(panel(page).getByText("Objective verified", { exact: true })).toBeVisible({ timeout: 60_000 });
  const ms = Date.now() - t0;
  const worst = await page.evaluate(() => Math.max(...(window as unknown as { gaps: number[] }).gaps));
  console.log(`[mobile, 6x slowdown] total ${ms} ms, longest freeze ${Math.round(worst)} ms`);
  expect(worst).toBeLessThan(200);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await axe(page, "mobile/verified");
  await ctx.close();
});

test("no page scrolls sideways, at any common width", async ({ page }) => {
  for (const path of ["/block/179940?tab=mining", "/block/179940", "/blocks", "/"]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    if (path.includes("mining")) await openMining(page, 179940);
    else await page.goto(path);
    await page.waitForTimeout(1500);
    for (const width of [360, 390, 640, 768, 900, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${path} at ${width} px`).toBeLessThanOrEqual(0);
    }
  }
});
