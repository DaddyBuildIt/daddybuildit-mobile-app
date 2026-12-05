import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { SCREENS, goTo, noNetwork, watchProblems } from "./support";

async function seriousFindings(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .analyze();
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme });

    test("every main screen has no serious accessibility findings", async ({ page }) => {
      test.setTimeout(120_000);
      await noNetwork(page);
      const problems = watchProblems(page);
      await page.goto("/");
      expect(await seriousFindings(page), "welcome").toEqual([]);
      await page.locator("#welcome-sample").click();
      await expect(page.locator("#sample-banner")).toBeVisible();
      for (const screen of SCREENS) {
        await goTo(page, screen);
        expect(await seriousFindings(page), screen).toEqual([]);
      }
      // A quote with an error showing, the timer running, and a dialog open.
      await goTo(page, "quote-qsampleshelf");
      await page.locator("#q-m0-qty").fill("1.2345");
      await expect(page.locator("#q-m0-qty-error")).toBeVisible();
      expect(await seriousFindings(page), "quote with an error").toEqual([]);
      await goTo(page, "job-jsamplecoffee");
      await page.locator("#timer-start").click();
      await expect(page.locator("#timer-clock")).toBeVisible();
      expect(await seriousFindings(page), "timer running").toEqual([]);
      await goTo(page, "more");
      await page.locator("#more-delete-all").click();
      await expect(page.locator("#dialog-confirm")).toBeVisible();
      expect(await seriousFindings(page), "dialog").toEqual([]);
      expect(problems).toEqual([]);
    });
  });
}

test("dark mode really changes the colours, and the theme attribute forces one", async ({
  browser,
}) => {
  const bg = async (scheme: "light" | "dark", force?: "light" | "dark") => {
    const context = await browser.newContext({ colorScheme: scheme });
    const page = await context.newPage();
    await noNetwork(page);
    await page.goto("/");
    if (force)
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), force);
    const value = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await context.close();
    return value;
  };
  expect(await bg("light")).toBe("rgb(247, 237, 218)");
  expect(await bg("dark")).toBe("rgb(26, 15, 4)");
  expect(await bg("dark", "light")).toBe("rgb(247, 237, 218)");
  expect(await bg("light", "dark")).toBe("rgb(26, 15, 4)");
});
