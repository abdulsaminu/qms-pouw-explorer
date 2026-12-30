import { expect, test } from "@playwright/test";
import { axe, control, interactive, resetControls, setTheme } from "./helpers";

test.beforeEach(resetControls);
test.afterAll(resetControls);

test("Data sources: every source, the four labels, what is checked, and accessible in both themes", async ({ page }) => {
  await page.goto("/data");
  await expect(page.getByRole("rowheader")).toHaveCount(3);
  await expect(page.locator('[data-status="rpc"]')).toContainText("Responding");
  await expect(page.locator('[data-status="blockscout"]')).toContainText("Responding");
  await expect(page.locator('[data-status="qubo"]')).toHaveText("Not used yet");
  await expect(page.locator("#labels dt")).toHaveText([/Observed/, /Calculated/, /Unavailable/, /Unverified/]);
  await expect(page.locator("#verified")).toContainText("does not verify the mining lottery");
  for (const theme of ["dark", "light"] as const) {
    await setTheme(page, theme);
    await axe(page, `data/${theme}`);
  }
  for (const width of [360, 390, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `at ${width} px`).toBeLessThanOrEqual(0);
  }
});

test("Data sources: a network reset is stated", async ({ page }) => {
  await control("reset=1");
  await page.goto("/data");
  await expect(page.locator("#network")).toContainText("Different: the network was restarted", { timeout: 20_000 });
});

test("reached from the footer, Overview and search; nothing points to an unbuilt page", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("contentinfo").getByRole("link", { name: "Data sources" }).click();
  await expect(page).toHaveURL(/\/data$/);
  await page.goto("/");
  await page.getByRole("link", { name: "Where the data comes from, and what is checked" }).click();
  await expect(page).toHaveURL(/\/data$/);
  await page.goto("/");
  await interactive(page);
  await page.keyboard.press("Control+k");
  await expect(page.locator('[role="option"][aria-disabled="true"]')).toHaveCount(0);
  await page.getByRole("option", { name: "Data sources" }).click();
  await expect(page).toHaveURL(/\/data$/);
  for (const path of ["/", "/data", "/network/rewards"]) {
    await page.goto(path);
    await expect(page.getByRole("contentinfo").getByRole("link", { name: "Source code" })).toBeVisible();
    await expect(page.getByText(/later stage/i)).toHaveCount(0);
    await expect(page.locator('header [aria-disabled="true"]')).toHaveCount(0);
  }
});

test("only the four labels are used; values this explorer cannot confirm say so", async ({ page }) => {
  await page.goto("/block/179940?tab=mining");
  await expect(page.getByRole("img", { name: /^Unverified/ }).first()).toBeVisible({ timeout: 30_000 });
  const paths = ["/", "/blocks", "/block/179940?tab=mining", "/block/179940?tab=rewards", "/qubo/179940", "/network/rewards", "/network/finality"];
  for (const path of paths) {
    await page.goto(path);
    await expect(page.getByRole("img", { name: /^(Observed|Calculated):/ }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("img", { name: /^(Protocol rule|Explorer analysis|Unconfirmed)/ })).toHaveCount(0);
  }
  await expect(page.locator("#heights").getByRole("img", { name: /^Unverified/ })).toHaveCount(1);
  await page.goto("/network/rewards");
  await expect(page.locator("#issuance").getByRole("img", { name: /^Unavailable/ })).toHaveCount(1, { timeout: 60_000 });
});
