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

/** Waits until the window backfill (500 blocks) has finished, or `ms` passes. */
export async function waitForWindow(page: Page, ms = 45_000) {
  await expect(page.getByText(/Last 500 blocks/).first()).toBeVisible({ timeout: ms });
}
