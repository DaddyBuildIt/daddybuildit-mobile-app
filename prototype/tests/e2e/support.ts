import { expect, type Page } from "@playwright/test";

/** Every screen worth checking, once the made-up shop is loaded. */
export const SCREENS = [
  "today",
  "quotes",
  "quote-qsampleshelf", // a draft quote
  "quote-qsampleside", // a locked quote
  "quote-qsamplebench", // a quote the customer said no to
  "customer-qsampleside",
  "jobs",
  "job-jsamplecoffee", // a job in progress
  "finish-jsamplecoffee",
  "job-jsampletable1", // a finished job
  "suggestions",
  "numbers",
  "more",
  "shoprate",
  "kinds",
  "stages",
  "export",
  "restore",
] as const;

/**
 * The page asks Google Fonts for its fonts. The tests need no network, so the
 * request is answered with an empty style sheet and the fallback fonts show.
 */
export async function noNetwork(page: Page) {
  await page.route("https://fonts.googleapis.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/css", body: "" }),
  );
}

/** Collects console errors, page errors and failed requests. */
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

export async function loadSample(page: Page) {
  await page.goto("/");
  await page.locator("#welcome-sample").click();
  await expect(page.locator("#sample-banner")).toContainText("Made-up example data");
}

export async function goTo(page: Page, hash: string) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await page.waitForFunction((h) => window.location.hash === `#${h}`, hash);
  await expect(page.locator("#main h1").first()).toBeVisible();
}

export async function expectNoSidewaysScroll(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll, "page is wider than the screen").toBeLessThanOrEqual(client);
}
