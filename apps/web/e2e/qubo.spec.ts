import { expect, test, type Page } from "@playwright/test";
import { axe, control, interactive, resetControls, setTheme } from "./helpers";

/** The QUBO page through the real app and proxy. SYNTHETIC: the QMS services are the local stand-in. */
test.beforeEach(async () => resetControls());
test.afterAll(async () => resetControls());

const verify = (page: Page) => page.getByRole("button", { name: "Verify in your browser" });
const coefficients = (page: Page) => page.getByRole("region", { name: "Coefficients", exact: true }).filter({ has: page.locator("table") }).last();
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test("a saved real problem: facts first, coefficients only after the user downloads the matrix", async ({ page }) => {
  const downloads: string[] = [];
  page.on("request", (r) => r.url().includes("/instance") && downloads.push(r.url()));
  await page.goto("/qubo/179940");
  await expect(page).toHaveTitle(/QUBO problem, block 179,940/);
  await expect(page.getByRole("img", { name: /Reported solution: \d+ of 1024/ })).toBeVisible();
  await expect(page.getByText("The coefficients are in the matrix file.")).toBeVisible();
  await page.waitForTimeout(1500);
  expect(downloads).toEqual([]);
  await axe(page, "qubo/before");

  await verify(page).click();
  await expect(page.locator("[data-verify=done]").getByText("Objective verified", { exact: true })).toBeVisible();
  expect(downloads).toHaveLength(1);
  // First values of the saved file, and its range.
  await expect(coefficients(page).locator("tbody tr").first().locator("td").nth(0)).toContainText("4,440,444,291,089,589");
  await expect(coefficients(page).locator("tbody tr").first().locator("td").nth(1)).toContainText("−4,364,275,755,171,998");
  await expect(page.getByText("−4,503,514,991,584,653", { exact: true })).toBeVisible();
  await expect(page.getByText("4,503,574,946,443,075", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Next columns" }).click();
  await expect(page.getByText("Rows 0 to 7, columns 8 to 15", { exact: true })).toBeVisible();
  await page.getByLabel("First row").fill("99999");
  await page.getByLabel("First row").press("Enter");
  await expect(page.getByText("Rows 1016 to 1023, columns 8 to 15", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Next rows" })).toBeDisabled();
  await page.getByLabel("First column").fill("abc");
  await page.getByLabel("First column").press("Enter");
  await expect(page.getByLabel("First column")).toHaveValue("8");
  expect(downloads).toHaveLength(1);

  for (const theme of ["dark", "light"] as const) {
    await setTheme(page, theme);
    await axe(page, `qubo/${theme}`);
  }
  for (const width of [360, 390, 768, 900, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await noOverflow(page);
  }
});

test("reached from the menu, search, block rows, Overview and the Mining tab", async ({ page }) => {
  await page.goto("/block/179940?tab=mining");
  await page.getByRole("link", { name: "Open problem" }).click();
  await expect(page).toHaveURL(/\/qubo\/179940$/);
  await page.getByRole("link", { name: "Block details" }).click();
  await expect(page).toHaveURL(/\/block\/179940$/);

  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "QUBO Explorer" }).click();
  await expect(page).toHaveURL(/\/qubo\/\d+$/);
  await expect(verify(page)).toBeEnabled();

  await interactive(page);
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Search" }).fill("q179949");
  await page.getByRole("combobox", { name: "Search" }).press("Enter");
  await expect(page).toHaveURL(/\/qubo\/179949$/);

  await page.goto("/blocks");
  await page.getByRole("link", { name: /^QUBO problem for block/ }).first().click();
  await expect(page).toHaveURL(/\/qubo\/\d+$/);

  await page.goto("/");
  await page.getByRole("link", { name: /coefficient matrix/ }).click();
  await expect(page).toHaveURL(/\/qubo\/\d+$/);
});

test("the result follows the block between pages; only one matrix is kept", async ({ page }) => {
  await page.goto("/qubo/180311");
  await verify(page).click();
  await expect(coefficients(page)).toBeVisible();
  await page.getByRole("link", { name: /^Next problem/ }).click();
  await expect(page).toHaveURL(/\/qubo\/180312$/);
  await expect(coefficients(page)).toHaveCount(0);
  await verify(page).click();
  await expect(coefficients(page)).toBeVisible();
  await page.getByRole("link", { name: /^Previous problem/ }).click();
  await expect(page.locator("[data-verify=done]")).toBeVisible();
  await expect(page.getByText(/keeps one matrix at a time/)).toBeVisible();
  await page.getByRole("button", { name: "Download again and verify" }).click();
  await expect(coefficients(page)).toBeVisible();
});

test("a mismatch still shows the coefficients; a damaged file shows none", async ({ page }) => {
  await control("wrongobj=180313");
  await page.goto("/qubo/180313");
  await verify(page).click();
  await expect(page.locator("[data-verify=done]").getByText("Objective mismatch", { exact: true })).toBeVisible();
  await expect(coefficients(page)).toBeVisible();
  await control("instance=corrupt");
  await page.goto("/qubo/180314");
  await verify(page).click();
  await expect(page.locator("[data-verify=failed]")).toBeVisible();
  await expect(coefficients(page)).toHaveCount(0);
});

test("missing and unavailable data are explained", async ({ page }) => {
  await page.goto("/qubo/99999999");
  await expect(page.getByText("Block 99,999,999 has not been produced yet.")).toBeVisible();
  await page.goto("/qubo/0");
  await expect(page.getByText("The QUBO service has no problem for block 0.")).toBeVisible();
  expect((await page.goto("/qubo/abc"))!.status()).toBe(404);
  await control("qubo=down");
  await page.goto("/qubo/180315");
  await expect(page.getByText(/^Unavailable ·/)).toBeVisible({ timeout: 40_000 });
  await control("qubo=up");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(verify(page)).toBeEnabled();
});

test("/qubo when RPC does not answer, then recovers", async ({ page }) => {
  await control("rpc=down");
  await page.goto("/qubo");
  await expect(page.getByText(/latest finalized block is unavailable/)).toBeVisible();
  await control("rpc=up");
  await page.getByRole("link", { name: "Try again" }).click();
  await expect(page).toHaveURL(/\/qubo\/\d+$/);
});
