import type { Browser, Page } from "@playwright/test";
import {
  BASE_URL,
  expect,
  expectNoSidewaysScroll,
  readCode,
  seriousFindings,
  settle,
  test,
  uniqueEmail,
  watchProblems,
} from "./support";

/**
 * The whole core loop in one sitting, at phone size, through the screens only:
 * a new person signs in and sets up the shop, adds a customer, quotes and sends,
 * the customer approves in their own browser, the job runs (timer, time by hand,
 * an expense), a change is sent and approved, the job is closed out, and the
 * lesson, "Jobs like this" and Your numbers show what happened. Every main screen
 * on the way gets the accessibility scan and the no-sideways-scroll check.
 *
 * Phone project only (390 wide). It is long on purpose, so it has a timeout of its own.
 */
const card = (page: Page, name: string) =>
  page.locator("section", { has: page.getByRole("heading", { level: 2, name, exact: true }) });

/** The two checks every main screen gets. */
async function check(page: Page, what: string) {
  await settle(page);
  await expectNoSidewaysScroll(page);
  expect(await seriousFindings(page), `${what}: accessibility findings`).toEqual([]);
}

/** The customer, in a browser of their own. */
async function customerBrowser(browser: Browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  return { context, page: await context.newPage() };
}

/** Waits for the builder to say it saved, then opens the preview and sends. Returns the link. */
async function previewAndSend(page: Page): Promise<string> {
  await expect(
    page.getByRole("region", { name: "Your price" }).locator(".bb-bar__status"),
  ).toHaveText("Saved");
  await page.getByRole("button", { name: "Preview and send" }).click();
  await expect(page).toHaveURL(/\/preview$/);
  await check(page, "the preview");
  await page.getByRole("button", { name: "Send and make the link" }).click();
  const field = page.getByLabel("The link for your customer");
  await expect(field).toHaveValue(new RegExp(`^${BASE_URL}/q/`));
  return field.inputValue();
}

/** The customer opens the link and approves with a typed name. */
async function approve(browser: Browser, url: string, what: "quote" | "change") {
  const c = await customerBrowser(browser);
  await c.page.goto(url);
  await check(c.page, `the customer's ${what}`);
  await expect(c.page.getByRole("heading", { name: `Approve this ${what}` })).toBeVisible();
  // A missing name is said in words, against its field.
  await c.page.getByRole("button", { name: "Approve" }).click();
  await expect(c.page.getByLabel("Your name")).toHaveAttribute("aria-invalid", "true");
  await expect(c.page.locator(".bb-error[role=alert]")).toContainText("Type your name to approve.");
  await c.page.getByLabel("Your name").fill("Pat Customer");
  await c.page.getByRole("button", { name: "Approve" }).click();
  await expect(c.page.getByText(new RegExp(`You approved this ${what} on`))).toBeVisible();
  // The form is gone, so the answer has focus rather than the page top.
  await expect(c.page.locator("div[tabindex='-1']")).toBeFocused();
  await expectNoSidewaysScroll(c.page);
  await c.context.close();
}

test("a new shop walks the whole loop in one sitting", async ({ page, browser }, info) => {
  test.skip(info.project.name !== "phone", "The loop is walked at 390 wide only");
  test.setTimeout(180_000);
  const problems = watchProblems(page);
  const email = uniqueEmail("loop");

  // 1. Sign in as a new person, through the emailed code, and set up the shop.
  await page.goto("/sign-in");
  await check(page, "sign in");
  await page.getByLabel("Your email").fill(email);
  await page.getByRole("button", { name: "Send me a code" }).click();
  await expect(page.getByLabel("6-number code")).toBeVisible();
  await page.getByLabel("6-number code").fill(await readCode(page.request, email));
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/welcome/);
  await check(page, "set up your shop");
  await page.getByLabel("Your shop's name").fill("Loop Demo Joinery");
  await page.getByLabel("Your name").fill("Sam Maker");
  await page.getByRole("button", { name: "Start using Benchbook" }).click();
  await expect(page).toHaveURL(/\/app/);
  await check(page, "Today, new shop");

  // The shop rate: $71.04 an hour.
  await page.goto("/app/more/shop-rate");
  await settle(page);
  await page.getByLabel("Overhead each month").fill("1,100");
  await page.getByLabel("Pay you want each year").fill("55000");
  await page.getByLabel("Weeks you work each year").fill("48");
  await page.getByLabel("Hours you work each week").fill("40");
  await page.getByLabel("Percent of those hours you can bill").fill("50");
  await page.getByRole("button", { name: "Save shop rate" }).click();
  await expect(page.getByText("Saved. Your shop rate is up to date.")).toBeVisible();
  await check(page, "shop rate");

  // A kind of work, from the starting list.
  await page.goto("/app/more/kinds");
  await settle(page);
  await page.getByRole("button", { name: "Cutting board" }).click();
  await expect(page.getByRole("heading", { name: "Cutting board" })).toBeVisible();
  await check(page, "kinds of job");

  // 2. A customer, with where they came from.
  await page.goto("/app/more/customers");
  await settle(page);
  await page.getByRole("button", { name: "Add a customer" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a customer" });
  await dialog.getByLabel("Name", { exact: true }).fill("Maple Street Dental");
  const source = dialog.getByRole("group", { name: "Where did they come from?" });
  await expect(source.getByRole("radio", { checked: true })).toHaveCount(0);
  await source.getByLabel("A show or market", { exact: true }).check();
  await check(page, "add a customer");
  await dialog.getByRole("button", { name: "Add this customer" }).click();
  await expect(page.getByText("Added Maple Street Dental.")).toBeVisible();

  // 3. A quote for them: 2 h of Milling and 1 h of Glue up, some wood, a line, a deposit.
  await page.goto("/app/quotes/new");
  await settle(page);
  await page.getByLabel("Title").fill("Maple cutting board");
  await page.getByLabel("Kind of job").selectOption({ label: "Cutting board" });
  await page.getByLabel("Customer").selectOption({ label: "Maple Street Dental" });
  await page.getByRole("button", { name: "Start this quote" }).click();
  await expect(page).toHaveURL(/\/app\/quotes\/[0-9a-f-]{36}$/);
  const quoteUrl = page.url();
  await page.getByLabel("Milling hours").fill("2");
  await page.getByLabel("Glue up hours").fill("1");
  await page.getByRole("button", { name: "Add a material" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a material" });
  await sheet.getByLabel("Name").fill("Maple");
  await sheet.getByLabel("Quantity").fill("10");
  await sheet.getByLabel("Unit", { exact: true }).selectOption({ label: "board foot" });
  await sheet.getByLabel("Cost of one unit").fill("9.00");
  await sheet.getByLabel("Waste").fill("10");
  await sheet.getByRole("button", { name: "Add this material" }).click();
  await expect(sheet).toBeHidden();
  await page.getByLabel("Deposit").fill("50");
  await page.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Line 1", { exact: true }).fill("A maple cutting board");
  await page.getByLabel("How many, line 1").fill("1");
  await page.getByLabel("Unit, line 1").fill("board");
  await check(page, "the quote builder");

  // Send it.
  const url = await previewAndSend(page);
  await check(page, "a sent quote");

  // 4. The customer opens the link in their own browser and approves.
  await approve(browser, url, "quote");

  // 5. The job starts from the approved quote.
  await page.goto(quoteUrl);
  await settle(page);
  await expect(page.getByRole("heading", { name: "Approved" })).toBeVisible();
  await page.getByRole("button", { name: "Start the job" }).click();
  await expect(page).toHaveURL(/\/app\/jobs\/[0-9a-f-]{36}$/);
  const jobUrl = page.url();
  await check(page, "a new job");

  // The timer, on a fake clock so nothing really waits: 1 h 12 min on Milling.
  await page.clock.install();
  await page.goto(jobUrl);
  await settle(page);
  await page.getByLabel("Stage", { exact: true }).first().selectOption("Milling");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByText("Running on Milling.")).toBeVisible();
  await page.clock.fastForward("01:12:00");
  await expect(page.getByRole("timer", { name: "Time so far" })).toHaveText("1 h 12 min");
  await check(page, "a job with the timer running");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  const entries = page.getByRole("list", { name: "Time entries" });
  await expect(entries.getByRole("listitem")).toHaveCount(1);

  // Time by hand: 3 hours, so the job runs over its 3 hours quoted.
  await page.getByLabel("Hours").first().fill("3");
  await page.getByLabel("Minutes").first().fill("0");
  await page.getByRole("button", { name: "Add this time" }).click();
  await expect(entries.getByRole("listitem")).toHaveCount(2);

  // An expense.
  await page.getByRole("button", { name: "Add an expense" }).click();
  await page.getByLabel("What was it for").fill("Mineral oil");
  await page.getByLabel("What it cost").fill("14.50");
  await page.getByRole("button", { name: "Save the expense" }).click();
  await expect(page.getByRole("list", { name: "Expenses" })).toContainText("Mineral oil");
  await expect(page.getByRole("list", { name: "Expenses" })).toContainText("$14.50");
  await check(page, "a job with time and an expense");

  // 6. A change to the running job. A missing reason is said against its field first.
  const change = card(page, "Change this job");
  await change.getByRole("button", { name: "Start a change" }).click();
  await expect(change.getByLabel("What changed?")).toHaveAttribute("aria-invalid", "true");
  await expect(change.getByRole("alert")).toContainText("Say what changed, in a few words.");
  await change.getByLabel("What changed?").fill("A juice groove on both sides");
  await change.getByRole("button", { name: "Start a change" }).click();
  await expect(page).toHaveURL(quoteUrl);
  await expect(page.getByText("Why: A juice groove on both sides")).toBeVisible();
  await page.getByRole("button", { name: "Add an extra" }).click();
  const extra = page.getByRole("dialog", { name: "Add an extra" });
  await extra.getByLabel("Name").fill("Groove work");
  await extra.getByLabel("Amount").fill("25");
  await extra.getByRole("button", { name: "Add this extra" }).click();
  await expect(extra).toBeHidden();
  await check(page, "a change being priced");
  const changeUrl = await previewAndSend(page);
  await approve(browser, changeUrl, "change");

  await page.goto(jobUrl);
  await settle(page);
  await expect(
    page.getByText(/Measured against the changed quote \(version 2\), approved/),
  ).toBeVisible();
  await expect(
    card(page, "Change this job").getByRole("list", { name: "Earlier changes" }),
  ).toContainText("Approved");
  await check(page, "a job after an approved change");

  // 7. Close the job out, and say why it ran over.
  await page.getByRole("button", { name: "The work is done" }).click();
  await page.getByRole("button", { name: "Close out this job" }).click();
  await expect(page.getByRole("heading", { name: "Look this over first" })).toBeFocused();
  const why = page.getByRole("group", { name: "Why did it run over?" });
  await expect(why.getByRole("radio", { checked: true })).toHaveCount(0);
  await why.getByLabel("Interruptions", { exact: true }).check();
  await check(page, "the close-out review");
  await page.getByRole("button", { name: "Yes, close out this job" }).click();
  await expect(page.getByText("Why it ran over:")).toBeVisible();
  await expect(card(page, "What this job paid")).toContainText("Interruptions");
  await expect(page.locator("#closed-card")).toBeFocused();

  // 8. What the job taught: one job is too few for a suggestion, and the card says so.
  const taught = card(page, "What this job taught you");
  await expect(taught).toBeVisible();
  await expect(taught).toContainText("No suggestion to make for Cutting board right now.");
  await expect(taught).toContainText("It takes 3 before there is a suggestion.");
  await check(page, "a closed job");

  // "Jobs like this" on a new quote of the same kind.
  await page.goto("/app/quotes/new");
  await settle(page);
  await page.getByLabel("Title").fill("A second cutting board");
  await page.getByLabel("Kind of job").selectOption({ label: "Cutting board" });
  await page.getByRole("button", { name: "Start this quote" }).click();
  await expect(page).toHaveURL(/\/app\/quotes\/[0-9a-f-]{36}$/);
  const like = card(page, "Jobs like this");
  await expect(like).toContainText("You have closed 1 job of this kind (Cutting board).");
  await expect(like).toContainText("ran over the most");
  await check(page, "a new quote with jobs like this");

  // 9. Your numbers: this job, the reason, and this customer's source.
  await page.goto("/app/more/numbers");
  await settle(page);
  await expect(card(page, "What an hour really paid")).toContainText("1 closed job");
  await expect(card(page, "Why jobs ran over")).toContainText("Interruptions");
  const where = card(page, "Where your work comes from");
  await expect(where).toContainText("A show or market");
  await expect(where).toContainText("100% won");
  await expect(where).toContainText("Won 1, lost 0.");
  await check(page, "your numbers");
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await seriousFindings(page), "your numbers, dark").toEqual([]);
  await page.emulateMedia({ colorScheme: "light" });

  // Today's strip and the plan, now with data behind them.
  await page.goto("/app");
  await expect(card(page, "This week")).toBeVisible();
  await check(page, "Today, with a closed job");
  await page.goto("/app/more/plan");
  await expect(page.getByRole("progressbar", { name: "Free jobs closed" })).toBeVisible();
  await check(page, "plan");

  // Nothing but the browser's own cancelled loads went wrong on the way.
  const cancelled = /^request failed: \S+ net::ERR_ABORTED$/;
  expect(problems.filter((p) => !cancelled.test(p))).toEqual([]);
});
