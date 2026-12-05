import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ROUTES, settle } from "./support";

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

    for (const route of ROUTES) {
      test(`${route.path} has no serious accessibility findings`, async ({ page }) => {
        await page.goto(route.path);
        await settle(page);
        expect(await seriousFindings(page)).toEqual([]);
      });
    }

    test("the kit with a sheet open has no serious findings", async ({ page }) => {
      await page.goto("/kit");
      await settle(page);
      await page.getByRole("button", { name: "Open a sheet" }).click();
      expect(await seriousFindings(page)).toEqual([]);
    });

    test("the not-found page has no serious findings", async ({ page }) => {
      await page.goto("/nope");
      await settle(page);
      expect(await seriousFindings(page)).toEqual([]);
    });
  });
}

test("dark mode really changes the colours", async ({ browser }) => {
  const bg = async (scheme: "light" | "dark") => {
    const context = await browser.newContext({ colorScheme: scheme });
    const page = await context.newPage();
    await page.goto("/");
    const value = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await context.close();
    return value;
  };
  expect(await bg("light")).toBe("rgb(247, 237, 218)");
  expect(await bg("dark")).toBe("rgb(26, 15, 4)");
});
