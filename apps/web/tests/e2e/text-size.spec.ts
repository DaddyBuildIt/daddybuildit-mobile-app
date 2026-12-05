import {
  doubleText,
  expect,
  expectNoSidewaysScroll,
  expectNotCutOff,
  test,
  ROUTES,
  settle,
} from "./support";
import { busyTimerPage } from "./timer-support";

for (const route of ROUTES) {
  test(`${route.path} works at 200% text size`, async ({ page, as }) => {
    await as(route.as);
    await page.goto(route.path);
    await settle(page);
    await doubleText(page);
    await expectNoSidewaysScroll(page);
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toBeVisible();
    const box = await heading.boundingBox();
    const width = page.viewportSize()?.width ?? 0;
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    await expectNotCutOff(page, ".bb-header, .bb-header__title-row, .bb-btn, .bb-tab");
  });
}

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme });
    test("the timer page at its fullest works at 200% text size", async ({ page, context }) => {
      await busyTimerPage(page, context, `fit200${scheme}`);
      await doubleText(page);
      await expectNoSidewaysScroll(page);
      const width = page.viewportSize()?.width ?? 0;
      for (const name of ["Stop", "Start the timer", "Add this time"]) {
        const button = page.getByRole("button", { name, exact: true });
        if ((await button.count()) === 0) continue;
        const box = await button.boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      }
      await expectNotCutOff(
        page,
        ".bb-header, .bb-header__title-row, .bb-btn, .bb-clock, .bb-notice",
      );
    });
  });
}

test("the tab bar at 200% keeps every tab whole and apart", async ({ page, as }) => {
  await as("member");
  await page.goto("/app");
  await settle(page);
  await doubleText(page);
  const width = page.viewportSize()?.width ?? 0;
  const links = await page.getByRole("navigation", { name: "Main" }).getByRole("link").all();
  const boxes = [];
  for (const link of links) {
    const box = await link.boundingBox();
    expect(box).not.toBeNull();
    boxes.push(box!);
  }
  for (const [i, box] of boxes.entries()) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const next = boxes[i + 1];
    if (next) expect(box.x + box.width).toBeLessThanOrEqual(next.x + 0.5);
  }
  await expectNotCutOff(page, ".bb-tab, .bb-tab span");
  // The last lines of the page are not hidden behind the tab bar.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const tabTop = (await page.locator(".bb-tabs").boundingBox())!.y;
  const mainBottom =
    (await page.locator("main > :last-child").boundingBox())!.y +
    (await page.locator("main > :last-child").boundingBox())!.height;
  expect(mainBottom).toBeLessThanOrEqual(tabTop);
});
