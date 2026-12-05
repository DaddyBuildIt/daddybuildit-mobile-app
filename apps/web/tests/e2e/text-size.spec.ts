import { expect, test, type Page } from "@playwright/test";
import { expectNoSidewaysScroll, ROUTES, settle } from "./support";

async function doubleText(page: Page) {
  await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  await page.evaluate(() => document.fonts.ready);
}

/** Nothing inside the element may be wider than the element, which would cut it off or spill out. */
async function expectNotCutOff(page: Page, selector: string) {
  const bad = await page.evaluate((sel) => {
    const out: string[] = [];
    document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
      if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.textContent?.trim()} is cut off`);
    });
    return out;
  }, selector);
  expect(bad).toEqual([]);
}

for (const route of ROUTES) {
  test(`${route.path} works at 200% text size`, async ({ page }) => {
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

test("the tab bar at 200% keeps every tab whole and apart", async ({ page }) => {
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
