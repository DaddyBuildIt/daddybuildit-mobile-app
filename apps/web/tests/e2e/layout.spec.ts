import { expect, expectNoSidewaysScroll, test, ROUTES, settle } from "./support";
import { busyTimerPage } from "./timer-support";

test.describe("320px wide", () => {
  test.use({ viewport: { width: 320, height: 568 } });
  for (const route of ROUTES) {
    test(`${route.path} does not scroll sideways`, async ({ page, as }) => {
      await as(route.as);
      await page.goto(route.path);
      await settle(page);
      await expectNoSidewaysScroll(page);
    });
  }
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`320px wide, timer page at its fullest, ${scheme} mode`, () => {
    test.use({ viewport: { width: 320, height: 568 }, colorScheme: scheme });
    test("a running timer and a waiting entry do not scroll sideways", async ({
      page,
      context,
    }) => {
      await busyTimerPage(page, context, `fit320${scheme}`);
      await expectNoSidewaysScroll(page);
    });
  });
}

test.describe("bottom tabs", () => {
  test("move between the four screens and mark the current one", async ({ page, as }) => {
    await as("member");
    await page.goto("/app");
    const tabs = page.getByRole("navigation", { name: "Main" });
    await expect(tabs.getByRole("link")).toHaveText(["Today", "Quotes", "Jobs", "More"]);
    await expect(tabs.getByRole("link", { name: "Today" })).toHaveAttribute("aria-current", "page");

    for (const [name, path] of [
      ["Quotes", "/app/quotes"],
      ["Jobs", "/app/jobs"],
      ["More", "/app/more"],
      ["Today", "/app"],
    ] as const) {
      await tabs.getByRole("link", { name }).click();
      await expect(page).toHaveURL(path);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
      await expect(tabs.locator('[aria-current="page"]')).toHaveText(name);
      await expect(tabs.locator('[aria-current="page"]')).toHaveCount(1);
    }
  });

  test("have touch targets of at least 48px", async ({ page, as }) => {
    await as("member");
    await page.goto("/app");
    for (const link of await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link")
      .all()) {
      const box = await link.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(48);
      expect(box?.width).toBeGreaterThanOrEqual(48);
    }
  });
});

test("the kit sheet opens, traps focus and closes", async ({ page }) => {
  await page.goto("/kit");
  await settle(page);
  await page.getByRole("button", { name: "Open a sheet" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a cost" });
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Open a sheet" })).toBeFocused();
});

test("the kit toast shows and closes", async ({ page }) => {
  await page.goto("/kit");
  await settle(page);
  await page.getByRole("button", { name: "Show a toast" }).click();
  const toast = page.getByRole("status").filter({ hasText: "Saved." });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Close" }).click();
  await expect(toast).toBeHidden();
});
