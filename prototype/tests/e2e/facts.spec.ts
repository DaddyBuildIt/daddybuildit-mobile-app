import { expect, test } from "@playwright/test";
import { goTo, loadSample, noNetwork, watchProblems } from "./support";

/** Check a radio the way a thumb does: the visible pill sits on top of it. */
const tap = (page: import("@playwright/test").Page, id: string) =>
  page.locator(`#${id}`).check({ force: true });

test("a quote can be marked lost with no reason, or with one, and taken back", async ({ page }) => {
  await noNetwork(page);
  const problems = watchProblems(page);
  await page.goto("/");
  await loadSample(page);
  await goTo(page, "quote-qsampleside");

  // Nothing is chosen, and the panel is closed until asked for.
  await expect(page.locator("#q-lost-panel")).toBeHidden();
  await page.locator("#q-lost-start").click();
  await expect(page.locator("#q-lost-panel")).toBeVisible();
  await expect(page.locator("#q-lost-reason")).toContainText("Why did they say no?");
  await expect(page.locator("#q-lost-reason")).toContainText("Optional");
  await expect(page.locator("#q-lost-reason input:checked")).toHaveCount(0);
  await expect(page.locator("#q-lost-reason label")).toHaveText([
    "Price",
    "Timing",
    "Went with someone else",
    "Never answered",
    "Changed their mind",
    "Other",
  ]);
  // Marked lost without choosing anything.
  await page.locator("#q-lost-save").click();
  await expect(page.locator("#q-status")).toHaveText("The customer said no");
  await expect(page.locator("#q-lost-rows")).toContainText("No reason given");

  // Back to waiting, then lost again with a reason.
  await page.locator("#q-reopen").click();
  await expect(page.locator("#q-status")).toHaveText("Locked, version 1");
  await page.locator("#q-lost-start").click();
  await tap(page, "q-lost-reason-went_elsewhere");
  await expect(page.locator("#q-lost-reason-clear")).toBeVisible();
  await page.locator("#q-lost-save").click();
  await expect(page.locator("#q-lost-rows")).toContainText("Went with someone else");
  await goTo(page, "quotes");
  await expect(page.locator("#quotes-list")).toContainText("The customer said no");

  // The numbers see it.
  await goTo(page, "numbers");
  await expect(page.locator("#num-lost")).toContainText("Went with someone else");
  await expect(page.locator("#num-quotes .bb-num-figures")).toContainText("Win rate");
  expect(problems).toEqual([]);
});

test("where a customer came from is optional and can be cleared", async ({ page }) => {
  await noNetwork(page);
  await page.goto("/");
  await loadSample(page);
  await goTo(page, "quote-qsampleshelf");
  await expect(page.locator("#q-source")).toContainText("Where did they come from?");
  await expect(page.locator("#q-source input:checked")).toHaveCount(0);
  await expect(page.locator("#q-source-clear")).toBeHidden();
  await tap(page, "q-source-social");
  await expect(page.locator("#q-source-clear")).toBeVisible();
  // It stays after leaving and coming back.
  await goTo(page, "quotes");
  await goTo(page, "quote-qsampleshelf");
  await expect(page.locator("#q-source-social")).toBeChecked();
  await page.locator("#q-source-clear").click();
  await expect(page.locator("#q-source input:checked")).toHaveCount(0);
  // A locked quote has the same choice.
  await goTo(page, "quote-qsampleside");
  await expect(page.locator("#q-source-repeat")).toBeChecked();
  await page.locator("#q-source-clear").click();
  await expect(page.locator("#q-source input:checked")).toHaveCount(0);
});

test("a job that ran over is asked why, one that did not is not, and the answer shows", async ({
  page,
}) => {
  await noNetwork(page);
  const problems = watchProblems(page);
  await page.goto("/");
  await loadSample(page);

  // The open job has not run over yet: no question.
  await goTo(page, "finish-jsamplecoffee");
  await expect(page.locator("#fin-price")).toBeVisible();
  await expect(page.locator("#fin-over")).toHaveCount(0);

  // Add enough time to run over, then the question shows with nothing chosen.
  await goTo(page, "job-jsamplecoffee");
  await page.locator("#job-add-hours").fill("20");
  await page.locator("#job-add-submit").click();
  await expect(page.locator("#job-entries")).toContainText("20 h");
  await page.locator("#job-finish").click();
  await expect(page.locator("#fin-over")).toContainText("Why did it run over?");
  await expect(page.locator("#fin-over")).toContainText("Optional");
  await expect(page.locator("#fin-over input:checked")).toHaveCount(0);
  await expect(page.locator("#fin-over label")).toHaveText([
    "I quoted too little time",
    "The customer changed things",
    "Materials",
    "Had to redo work",
    "Interruptions",
    "Other",
  ]);
  await tap(page, "fin-over-rework");
  await page.locator("#fin-save").click();
  await expect(page.locator("#job-over-reason")).toContainText("Had to redo work");

  // It is in the numbers.
  await goTo(page, "numbers");
  await expect(page.locator("#num-over")).toContainText("Had to redo work");
  await expect(page.locator("#num-over")).toContainText("I quoted too little time");
  await expect(page.locator("#num-over")).toContainText("No reason given");
  expect(problems).toEqual([]);
});

test("the numbers show the three new sections, with the made-up shop and with nothing", async ({
  page,
}) => {
  await noNetwork(page);
  await page.goto("/");
  await page.locator("#welcome-setup").click();
  await goTo(page, "numbers");
  // Nothing yet: one calm sentence each, no empty table.
  await expect(page.locator("#num-lost")).toContainText("No quote has been lost yet");
  await expect(page.locator("#num-over")).toContainText("Finish your first job");
  await expect(page.locator("#num-source")).toContainText("Nothing to show yet");
  await expect(page.locator("#num-lost .bb-num-bars")).toHaveCount(0);
  await expect(page.locator("#num-source .bb-num-bars")).toHaveCount(0);

  await goTo(page, "more");
  await page.locator("#more-load-sample").click();
  await page.locator("#dialog-confirm").click();
  await expect(page.locator("#sample-banner")).toBeVisible();
  await goTo(page, "numbers");
  await expect(page.locator("#num-lost")).toContainText("Price");
  await expect(page.locator("#num-lost")).toContainText("No reason given");
  await expect(page.locator("#num-over")).toContainText("4 jobs ran over");
  await expect(page.locator("#num-source")).toContainText("Social media");
  await expect(page.locator("#num-source")).toContainText("Not said");
  await expect(page.locator("#num-source")).toContainText("% won");
  await expect(page.locator("#num-quotes .bb-num-figures")).toContainText("Lost");
  // Nothing spills sideways at phone width.
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(wide).toBe(false);
});
