import { expect, test } from "@playwright/test";
import { control, resetControls } from "./helpers";

/** Regressions found by the live integration run of 23 Dec 2026. */
test.beforeEach(async () => resetControls());
test.afterAll(async () => resetControls());

test("a block opened before Blockscout has indexed it fills in without a reload", async ({ page }) => {
  const { head } = await control("");
  await control(`unindexed=${head}`);
  await page.goto(`/block/${head}`);
  await expect(page.getByText("Waiting for Blockscout.")).toBeVisible();
  await page.waitForTimeout(4_500); // past the +3 s re-check, still 404
  await expect(page.getByText("Waiting for Blockscout.")).toBeVisible();
  await expect(page.getByText(/Unavailable · Not found/)).toHaveCount(0);
  await control("clear=1");
  await expect(page.locator("li", { hasText: "Block hash: RPC vs Blockscout" })).toContainText("Agree", { timeout: 12_000 });
});

test("Blockscout ahead on finality: no alarm until a later RPC reading confirms it", async ({ page }) => {
  await control("freeze=1");
  const { head } = await control("");
  await control(`ahead=${head}`);
  await page.goto(`/block/${head}`);
  const line = page.locator("li", { hasText: "Finality: RPC finalized tag vs Blockscout" });
  const alarm = page.getByText("Sources disagree about this block");
  await expect(line).toContainText("Not available");
  await expect(alarm).toHaveCount(0);
  // The RPC keeps contradicting Blockscout on the next 10 s poll: now it is a real mismatch.
  await expect(alarm).toBeVisible({ timeout: 25_000 });
  await expect(line).toContainText("Mismatch");
});
