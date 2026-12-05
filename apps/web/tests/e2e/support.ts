import { expect, type Page } from "@playwright/test";

/** Every address a person can reach, and the heading it should show. */
export const ROUTES = [
  { path: "/", heading: "Know what a job has to cost." },
  { path: "/sign-in", heading: "Sign in" },
  { path: "/app", heading: "Today" },
  { path: "/app/quotes", heading: "Quotes" },
  { path: "/app/jobs", heading: "Jobs" },
  { path: "/app/more", heading: "More" },
  { path: "/kit", heading: "UI kit" },
] as const;

/** Collects console errors, page errors and failed requests so a test can check there were none. */
export function watchProblems(page: Page) {
  const problems: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  page.on("requestfailed", (r) =>
    problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`),
  );
  page.on("response", (r) => {
    if (r.status() >= 400) problems.push(`status ${r.status()}: ${r.url()}`);
  });
  return problems;
}

/** Waits until fonts are loaded, so layout checks measure the real text. */
export async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

export async function expectNoSidewaysScroll(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll, "page is wider than the screen").toBeLessThanOrEqual(client);
}
