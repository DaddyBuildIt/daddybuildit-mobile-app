import { expect, test } from "@playwright/test";
import {
  SCREENS,
  expectNoSidewaysScroll,
  goTo,
  loadSample,
  noNetwork,
  watchProblems,
} from "./support";

test("no screen scrolls sideways, and the buttons are big enough to tap", async ({ page }) => {
  test.setTimeout(90_000);
  await noNetwork(page);
  const problems = watchProblems(page);
  await loadSample(page);
  for (const screen of SCREENS) {
    await goTo(page, screen);
    await expectNoSidewaysScroll(page);
    const small = await page.evaluate(() => {
      const out: string[] = [];
      const sel =
        "button, a.bb-btn, .bb-tab, input:not([type=radio]), select, textarea, .bb-pill span, .bb-listlink, summary";
      for (const el of document.querySelectorAll<HTMLElement>(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.height < 47.5)
          out.push(
            `${el.tagName.toLowerCase()}#${el.id} ${el.textContent?.slice(0, 20)} ${Math.round(r.height)}px`,
          );
      }
      return out;
    });
    expect(small, `small touch targets on #${screen}`).toEqual([]);
  }
  expect(problems).toEqual([]);
});

test("nothing breaks at twice the text size", async ({ page }) => {
  test.setTimeout(90_000);
  await noNetwork(page);
  await loadSample(page);
  await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  for (const screen of SCREENS) {
    await goTo(page, screen);
    await expectNoSidewaysScroll(page);
  }
});

test("the first screen and the dialog do not scroll sideways either", async ({ page }) => {
  await noNetwork(page);
  await page.goto("/");
  await expectNoSidewaysScroll(page);
  await page.locator("#welcome-sample").click();
  await goTo(page, "more");
  await page.locator("#more-delete-all").click();
  await expect(page.locator("#dialog-confirm")).toBeVisible();
  await expectNoSidewaysScroll(page);
  await page.keyboard.press("Escape");
  await expect(page.locator("#dialog-confirm")).toHaveCount(0);
});

test("the tab bar sits at the bottom and keyboard focus is visible", async ({ page }) => {
  await noNetwork(page);
  await loadSample(page);
  const box = await page.locator("#tabs").boundingBox();
  const viewport = page.viewportSize()!;
  expect(Math.round(box!.y + box!.height)).toBe(viewport.height);
  // Walk the page with the keyboard: whatever has focus shows it.
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    const outline = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const s = getComputedStyle(el);
      return `${el.tagName} ${s.outlineStyle} ${s.outlineWidth}`;
    });
    expect(outline).toMatch(/solid 3px/);
  }
});
