import { expect, test, ROUTES, seriousFindings, settle } from "./support";
import { busyTimerPage } from "./timer-support";

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme });

    for (const route of ROUTES) {
      test(`${route.path} has no serious accessibility findings`, async ({ page, as }) => {
        await as(route.as);
        await page.goto(route.path);
        await settle(page);
        expect(await seriousFindings(page)).toEqual([]);
      });
    }

    test("the timer page with a job, a running timer and a waiting entry has no serious findings", async ({
      page,
      context,
    }) => {
      await busyTimerPage(page, context, `a11y${scheme}`);
      expect(await seriousFindings(page)).toEqual([]);
    });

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
