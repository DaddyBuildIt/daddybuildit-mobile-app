import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { goTo, loadSample, noNetwork, watchProblems } from "./support";

/** The engine's own version, read from its source, so this test follows a version bump. */
function engineVersion(): string {
  const file = fileURLToPath(new URL("../../../packages/engine/src/working.ts", import.meta.url));
  const found = /ENGINE_VERSION = "(\d+\.\d+\.\d+)"/.exec(readFileSync(file, "utf8"));
  if (!found?.[1]) throw new Error("Could not read ENGINE_VERSION from the engine's source.");
  return found[1];
}

test("the whole loop, from setting up the shop to deleting everything, with no window.claude", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await noNetwork(page);
  const problems = watchProblems(page);
  await page.addInitScript(() => {
    // Make sure this run has no platform at all.
    delete (window as unknown as { claude?: unknown }).claude;
  });

  // 1. First open, then the shop rate: the worked example.
  await page.goto("/");
  await expect(page.locator("#page-title")).toHaveText("Know what a job has to cost.");
  await page.locator("#welcome-setup").click();
  await expect(page).toHaveURL(/#shoprate$/);
  await page.locator("#rate-overhead").fill("1100");
  await page.locator("#rate-pay").fill("55000");
  await expect(page.locator("#rate-value")).toHaveText("$71.04");
  await expect(page.locator("#rate-result")).toContainText("$13.75");
  await expect(page.locator("#rate-result")).toContainText("$57.29");
  await page.locator("#rate-math summary").click();
  await expect(page.locator("#rate-math")).toContainText("Shop rate");
  // A bad number is explained next to its field, in plain words.
  await page.locator("#rate-weeks").fill("99");
  await expect(page.locator("#rate-weeks-error")).toBeVisible();
  await expect(page.locator("#rate-weeks-error")).not.toContainText(/OUT_OF_RANGE|Error/);
  await page.locator("#rate-weeks").fill("48");
  await expect(page.locator("#rate-value")).toHaveText("$71.04");

  // 2. A quote.
  await page.locator("#rate-next").click();
  await page.locator("#q-name").fill("Walnut dining table");
  await page.locator("#q-add-material").click();
  await page.locator("#q-m0-name").fill("Walnut");
  await page.locator("#q-m0-qty").fill("10");
  await page.locator("#q-m0-unit").selectOption("board_foot");
  await page.locator("#q-m0-cost").fill("14");
  await page.locator("#q-m0-waste").fill("20");
  await page.locator("#q-add-labour").click();
  await page.locator("#q-l0-stage").selectOption("Joinery");
  await page.locator("#q-l0-hours").fill("6");
  await page.locator("#q-l0-minutes").fill("0");
  await page.locator("#q-add-extra").click();
  await page.locator("#q-x0-name").fill("Delivery");
  await page.locator("#q-x0-amount").fill("50");
  await page.locator("#q-margin").fill("35");
  await page.locator("#q-rounding-2").check({ force: true });
  await page.locator("#q-deposit").fill("50");
  // $168.00 materials + $426.24 labour + $50.00 extras = $644.24; at 35% margin $991.14; up to $995.00.
  await expect(page.locator("#q-price")).toHaveText("$995.00");
  await expect(page.locator("#q-markup")).toHaveValue("53.85");
  await page.locator("#q-math summary").click();
  await expect(page.locator("#q-math")).toContainText("Job cost");
  // A bad number shows next to the field, not as a code.
  await page.locator("#q-m0-qty").fill("1.2345");
  await expect(page.locator("#q-m0-qty-error")).toBeVisible();
  await page.locator("#q-m0-qty").fill("10");
  await expect(page.locator("#q-price")).toHaveText("$995.00");

  // 3. Lock it. It cannot be edited; editing starts version 2.
  await page.locator("#q-lock").click();
  await expect(page.locator("#q-status")).toHaveText("Locked, version 1");
  await expect(page.locator("#q-locked-price")).toHaveText("$995.00");
  await expect(page.locator("#q-version-rows")).toContainText(/[0-9a-f]{16}/);
  await expect(page.locator("#q-name")).toHaveCount(0);

  // 4. The customer view shows no costs.
  await page.locator("#q-customer").click();
  const sheet = page.locator("#customer-sheet");
  await expect(sheet).toContainText("Walnut dining table");
  await expect(sheet).toContainText("$995.00");
  await expect(sheet).toContainText("$497.50");
  const main = (await page.locator("#main").innerText()).toLowerCase();
  for (const hidden of [
    "71.04",
    "644.24",
    "426.24",
    "168.00",
    "margin",
    "markup",
    "hours",
    "shop rate",
    "53.85",
    "35%",
  ]) {
    expect(main, `customer view must not show ${hidden}`).not.toContain(hidden);
  }
  await page.locator("#customer-approve").click();
  await expect(page.locator("#q-status")).toContainText("Approved");

  // 5. Start the job and run the timer.
  await page.locator("#q-start-job").click();
  await expect(page.locator("#page-title")).toHaveText("Walnut dining table");
  await page.locator("#timer-start").click();
  await expect(page.locator("#timer-clock")).toBeVisible();
  await page.waitForTimeout(1500);
  const clockBefore = await page.locator("#timer-clock").innerText();
  expect(clockBefore).not.toBe("0:00:00");
  // Reload mid-timer: it is still running.
  await page.reload();
  await expect(page.locator("#timer-clock")).toBeVisible();
  await page.waitForTimeout(1100);
  const clockAfter = await page.locator("#timer-clock").innerText();
  expect(clockAfter).not.toBe("0:00:00");
  // One timer across the app: Today shows it too.
  await goTo(page, "today");
  await expect(page.locator("#today-clock")).toBeVisible();
  await page.locator("#today-open-job").click();
  await page.locator("#timer-stop").click();
  await expect(page.locator("#timer-start")).toBeVisible();
  await expect(page.locator("#job-entries")).toContainText("Joinery");

  // 6. Time by hand, an expense and the deposit.
  await page.locator("#job-add-hours").fill("5");
  await page.locator("#job-add-minutes").fill("30");
  await page.locator("#job-add-note").fill("Glue up");
  await page.locator("#job-add-submit").click();
  await expect(page.locator("#job-entries")).toContainText("5 h 30 min");
  await page.locator("#job-x-what").fill("Hardwood");
  await page.locator("#job-x-amount").fill("190");
  await page.locator("#job-x-submit").click();
  await expect(page.locator("#job-expenses")).toContainText("$190.00");
  await expect(page.locator("#job-dep-amount")).toHaveValue("497.50");
  await page.locator("#job-dep-submit").click();
  await expect(page.locator("#job-deposits")).toContainText("$497.50");
  await expect(page.locator("#job-stages")).toContainText("Joinery");

  // 7. Close-out.
  await page.locator("#job-finish").click();
  await expect(page.locator("#fin-price")).toHaveValue("995.00");
  await page.locator("#fin-fee").fill("3");
  await expect(page.locator("#co-paid")).toHaveText(/^\$\d[\d,]*\.\d\d$/);
  await expect(page.locator("#closeout")).toContainText("an hour");
  await expect(page.locator("#co-needed")).toContainText("$");
  await expect(page.locator("#co-stages")).toContainText("Joinery");
  await page.locator("#fin-save").click();
  await expect(page.locator("#closeout")).toBeVisible();
  await expect(page.locator("#page-title")).toHaveText("Walnut dining table");

  // 8. The made-up shop, a suggestion, and using it in a new quote.
  await goTo(page, "more");
  await page.locator("#more-load-sample").click();
  await expect(page.locator("#dialog-confirm")).toBeVisible();
  await page.locator("#dialog-confirm").click();
  await expect(page.locator("#sample-banner")).toContainText("Made-up example data");
  await goTo(page, "suggestions");
  await expect(page.locator("#sug-dining-table-sanding-text")).toHaveText(
    "Sanding has taken about 1.4 times what you quoted, on 4 jobs.",
  );
  await page.locator("#sug-dining-table-sanding-accept").click();
  await expect(page.locator("#sug-dining-table-sanding-text")).toBeVisible();
  await goTo(page, "quotes");
  await page.locator("#quotes-new").click();
  await page.locator("#q-name").fill("Cherry dining table");
  await expect(page.locator("#q-kind")).toHaveValue("Dining table");
  await page.locator("#q-add-labour").click();
  await page.locator("#q-l0-stage").selectOption("Sanding");
  await page.locator("#q-l0-hours").fill("5");
  await page.locator("#q-l0-minutes").fill("0");
  // Nothing changes by itself.
  await expect(page.locator("#q-l0-hours")).toHaveValue("5");
  await page.locator("#q-use-taught").click();
  await expect(page.locator("#q-l0-hours")).toHaveValue("7");
  await expect(page.locator("#q-l0-minutes")).toHaveValue("0");
  await expect(page.locator("#q-taught-note")).toContainText("Sanding");

  // 9. Export shows JSON.
  await goTo(page, "export");
  const text = await page.locator("#export-text").inputValue();
  const doc = JSON.parse(text);
  expect(doc.benchbook).toBe("export");
  expect(doc.quotes.length).toBeGreaterThan(3);
  await expect(page.locator("#export-save")).toBeHidden();

  // 10. Delete everything needs the word DELETE.
  await goTo(page, "more");
  await page.locator("#more-delete-all").click();
  await expect(page.locator("#dialog-confirm")).toBeDisabled();
  await page.locator("#dialog-type").fill("DELETE");
  await expect(page.locator("#dialog-confirm")).toBeEnabled();
  await page.locator("#dialog-confirm").click();
  await expect(page.locator("#page-title")).toHaveText("Know what a job has to cost.");
  await page.reload();
  await expect(page.locator("#welcome-setup")).toBeVisible();

  expect(problems).toEqual([]);
});

test("a locked quote cannot be edited, and editing starts version 2", async ({ page }) => {
  await noNetwork(page);
  const problems = watchProblems(page);
  await loadSample(page);
  await goTo(page, "quote-qsampleside");
  await expect(page.locator("#q-status")).toHaveText("Locked, version 1");
  await expect(page.locator("#q-edit")).toContainText("version 2");
  await page.locator("#q-edit").click();
  await expect(page.locator("#q-name")).toBeVisible();
  await expect(page.locator("#page-title")).toBeVisible();
  await expect(page.locator("main")).toContainText("Version 2, a draft");
  await page.locator("#q-l0-hours").fill("3");
  await page.locator("#q-lock").click();
  await expect(page.locator("#q-status")).toHaveText("Locked, version 2");
  expect(problems).toEqual([]);
});

test("a first-time visitor can look at the made-up shop and clear it", async ({ page }) => {
  await noNetwork(page);
  await loadSample(page);
  for (const hash of ["quotes", "jobs", "more"]) {
    await goTo(page, hash);
    await expect(page.locator("#sample-banner")).toBeVisible();
  }
  await page.locator("#sample-clear").click();
  await page.locator("#dialog-confirm").click();
  await expect(page.locator("#welcome-setup")).toBeVisible();
});

test("the notice about customer details is on the More screen", async ({ page }) => {
  await noNetwork(page);
  await loadSample(page);
  await goTo(page, "more");
  await expect(page.locator("#more-notice")).toContainText(
    "This phone version is for trying the flow in your own shop. Do not type customer names, phone numbers or emails here yet.",
  );
  await expect(page.locator("#more-engine")).toContainText(engineVersion());
});

test("restore from an export puts the data back", async ({ page }) => {
  await noNetwork(page);
  await loadSample(page);
  await goTo(page, "export");
  const text = await page.locator("#export-text").inputValue();
  await goTo(page, "more");
  await page.locator("#more-clear-sample").click();
  await page.locator("#dialog-confirm").click();
  await expect(page.locator("#welcome-restore")).toBeVisible();
  await page.locator("#welcome-restore").click();
  await page.locator("#restore-text").fill("not an export");
  await page.locator("#restore-check").click();
  await expect(page.locator("#restore-text-error")).toContainText("not a Benchbook export");
  await page.locator("#restore-text").fill(text);
  await page.locator("#restore-check").click();
  await expect(page.locator("#restore-go")).toBeVisible();
  await page.locator("#restore-go").click();
  await page.locator("#dialog-confirm").click();
  await expect(page.locator("#sample-banner")).toBeVisible();
  await goTo(page, "quotes");
  await expect(page.locator("#quotes-list")).toContainText("Oak bookshelf");
});
