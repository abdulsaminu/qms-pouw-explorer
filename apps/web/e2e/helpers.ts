import { expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

export const STANDIN = "http://127.0.0.1:8599";
export async function control(q: string) {
  const r = await fetch(`${STANDIN}/__control?${q}`);
  return (await r.json()) as { head: number; finalized: number };
}
export async function resetControls() {
  await control("blockscout=up&qubo=up&rpc=up&instance=ok&clear=1&reset=0&freeze=0&finstuck=0&gaps=0&safe=ok");
}

/** WCAG 2.2 AA rules; returns violations for the report. */
export async function axe(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const v = r.violations.map((x) => `${label}: ${x.id} (${x.impact}) ×${x.nodes.length} — ${x.nodes[0]?.target.join(" ")}`);
  expect(v, v.join("\n")).toEqual([]);
}

export async function setTheme(page: Page, theme: "dark" | "light") {
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
    localStorage.setItem("theme", t);
  }, theme);
}

/**
 * Waits until the page's scripts have taken over the server's HTML. Keys pressed
 * before that do nothing, which a slow machine makes likely right after goto().
 */
export async function interactive(page: Page) {
  await page.waitForFunction(() => {
    const h1 = document.querySelector("main h1");
    const taken = (e: Element) => Object.keys(e).some((k) => k.startsWith("__reactFiber$"));
    return !!document.documentElement.dataset.pollRole && (!h1 || taken(h1));
  });
  // The key listeners are added just after that, on a busy machine up to 0.6 s later. Two idle moments in a row mean that work is done.
  await page.evaluate(() => new Promise<void>((done) => requestIdleCallback(() => setTimeout(() => requestIdleCallback(() => done()), 100))));
}

/** Waits until the window backfill (500 blocks) has finished, or `ms` passes. */
export async function waitForWindow(page: Page, ms = 45_000) {
  await expect(page.getByText(/Last 500 blocks/).first()).toBeVisible({ timeout: ms });
}
