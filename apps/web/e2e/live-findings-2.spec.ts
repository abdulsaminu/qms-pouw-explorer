import { expect, test, type Page } from "@playwright/test";
import { control, resetControls } from "./helpers";

/** Regressions for live findings 3–5 (integration run of 23 Dec 2026). */
test.beforeEach(async () => resetControls());
test.afterAll(async () => resetControls());

test("finding 3: no hydration error while Blockscout fails, over repeated loads", async ({ browser }) => {
  let errors = 0;
  const seen: string[] = [];
  for (const path of [...Array(20).fill("/blocks"), ...Array(10).fill("/")]) {
    const ctx = await browser.newContext();
    await ctx.route(/127\.0\.0\.1:8599\/api\/v2/, (r) => r.abort("connectionrefused"));
    const page = await ctx.newPage();
    page.on("pageerror", (e) => {
      if (/#418|#423|#425|Hydration/i.test(e.message)) {
        errors++;
        seen.push(`${path}: ${e.message.slice(0, 120)}`);
      }
    });
    await page.goto(path);
    await page.waitForTimeout(1_500);
    await ctx.close();
  }
  expect(errors, seen.join("\n")).toBe(0);
});

test("finding 3: the stored theme is applied before first paint", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  let atParse: string | null = null;
  await page.exposeFunction("__themeAtParse", (t: string) => (atParse = t));
  await page.addInitScript(() =>
    document.addEventListener("DOMContentLoaded", () => (window as unknown as { __themeAtParse(t: string): void }).__themeAtParse(document.documentElement.dataset.theme ?? "")),
  );
  await page.goto("/blocks");
  await expect.poll(() => atParse).toBe("light");
});

test("finding 4: depth is unknown, not wrong, while finalized readings are stuck", async ({ page }) => {
  await page.goto("/");
  const strip = page.getByRole("region", { name: "Network status" });
  const depth = strip.locator("span", { hasText: /^Unfinalized depth/ }).locator(".num");
  await expect(depth).toHaveText(/^\d+$/);
  await control("finstuck=1");
  await expect(strip.getByLabel(/^Unknown\. The last RPC reading is more than 25 s old/)).toBeVisible({ timeout: 45_000 });
  await control("finstuck=0");
  await expect(depth).toHaveText(/^\d+$/, { timeout: 30_000 });
});

test("finding 4: depth stays right when several blocks arrive between finalized polls", async ({ context }) => {
  test.setTimeout(200_000);
  const depthOf = (p: Page) => p.getByRole("region", { name: "Network status" }).locator("span", { hasText: /^Unfinalized depth/ }).locator(".num");
  const page = await context.newPage();
  await page.goto("/");
  await expect(depthOf(page)).toHaveText(/^[23]$/);
  const follower = await context.newPage();
  await follower.goto("/");
  await expect(follower.locator("html")).toHaveAttribute("data-poll-role", "follower");
  await expect(depthOf(follower)).toHaveText(/^[23]$/);

  // Hold the chain until at least two blocks are due, then release them just after a finalized poll:
  // the 5 s head poll sees them first, about 5 s before the next finalized poll.
  let jumped = 0;
  for (let i = 0; i < 3 && jumped < 2; i++) {
    const held = await control("freeze=1");
    await page.waitForTimeout(35_000);
    await page.waitForResponse((r) => r.url().endsWith("/rpc") && (r.request().postData() ?? "").includes('"finalized"'));
    jumped = (await control("freeze=0")).head - held.head;
  }
  expect(jumped).toBeGreaterThanOrEqual(2);
  // The stand-in's own depth is 2 or 3; mixing readings would show at least 4.
  const seen = new Set<string>();
  for (let i = 0; i < 24; i++) {
    seen.add(`leader ${await depthOf(page).innerText()}`);
    seen.add(`follower ${await depthOf(follower).innerText()}`);
    await page.waitForTimeout(500);
  }
  expect([...seen].filter((x) => !/ [23]$/.test(x))).toEqual([]);
});

test("finding 5: an out-of-order block keeps its row and fills in", async ({ page }) => {
  await control("gaps=1");
  await page.goto("/");
  const waiting = page.locator("#stream tbody tr[data-indexing='true']").first();
  await expect(waiting).toBeVisible({ timeout: 60_000 });
  const h = (await waiting.locator("td:first-child a.num").innerText()).trim();
  // Heights in the stream stay contiguous while the block is missing.
  const hs = (await page.locator("#stream tbody tr td:first-child a.num").allInnerTexts()).map((t) => Number(t.replace(/,/g, "")));
  for (let i = 1; i < hs.length; i++) expect(hs[i - 1]! - hs[i]!).toBe(1);
  // Still with late indexing on: the targeted re-read fills the row once Blockscout has it.
  const row = page.locator("#stream tbody tr", { has: page.getByRole("link", { name: `Block ${h}`, exact: true }) });
  await expect(row).not.toHaveAttribute("data-indexing", "true", { timeout: 40_000 });
  await expect(row.getByText(/^Waiting for Blockscout$/)).toHaveCount(0);
});
