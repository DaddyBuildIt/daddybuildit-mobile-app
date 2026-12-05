import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import {
  BASE_URL,
  doubleText,
  expect,
  expectNoSidewaysScroll,
  expectNotCutOff,
  SAME_ORIGIN,
  seriousFindings,
  settle,
  signIn,
  test,
  uniqueEmail,
} from "./support";

/**
 * Close-out and what jobs teach: how the job is going, the review and the
 * confirm, the frozen result, suggestions after three closed jobs of a kind,
 * accepting, editing, dismissing and removing, and the quote builder using the
 * lessons once.
 */

const api = async (
  page: Page,
  method: "get" | "post" | "put" | "delete",
  path: string,
  data: unknown,
  expected: number,
  headers: Record<string, string> = {},
) => {
  const res = await page.request[method](path, {
    headers: { ...SAME_ORIGIN, ...headers },
    data: method === "get" ? undefined : data,
  });
  expect(res.status(), `${method} ${path}`).toBe(expected);
  return res.json();
};

async function freshShop(page: Page, label: string) {
  await signIn(page.request, uniqueEmail(label), { shopName: `${label} Demo Joinery` });
  await api(
    page,
    "put",
    "/api/v1/shop-rate",
    {
      overheadLines: [{ id: "overhead", name: "Overhead", monthlyCents: 110000 }],
      payWantedYearCents: 5500000,
      weeksPerYear: 48,
      hoursPerWeek: 40,
      billablePercent: 50,
    },
    200,
  );
}

/** Design 1 h and Milling 2 h 30 min: $615.20, materials $132.00, extras $50.00. */
const worked = (title: string, jobTypeId: string | null) => ({
  title,
  customerId: null,
  jobTypeId,
  materials: [
    {
      id: "m1",
      name: "Walnut",
      quantity: 10,
      unit: "board_foot",
      unitCostCents: 1200,
      wastePercent: 10,
    },
  ],
  labour: [
    { id: "l1", stage: "Design", minutes: 60 },
    { id: "l2", stage: "Milling", minutes: 150 },
  ],
  extras: [{ id: "e1", name: "Delivery", amountCents: 5000 }],
  marginPercent: 30,
  finalRounding: "none",
  depositPercent: 50,
  customerLines: [{ description: "A walnut dining table, seats six", quantity: 1, unit: "table" }],
  expectedPriceCents: 61520,
});

async function newKind(page: Page, name: string, stages = ["Design", "Milling", "Finish"]) {
  const { jobType } = await api(page, "post", "/api/v1/job-types", { name, stages }, 201);
  return jobType.id as string;
}

/** A quote sent through the screens, then marked approved (the customer said yes in person). */
async function approvedQuote(page: Page, title: string, jobTypeId: string | null): Promise<string> {
  const { quote } = await api(page, "post", "/api/v1/quotes", { title }, 201);
  await api(page, "put", `/api/v1/quotes/${quote.id}/draft`, worked(title, jobTypeId), 200);
  await page.goto(`/app/quotes/${quote.id}`);
  await page.getByRole("button", { name: "Preview and send" }).click();
  await expect(page).toHaveURL(/\/preview$/);
  await page.getByRole("button", { name: "Send and make the link" }).click();
  await expect(page.getByLabel("The link for your customer")).toHaveValue(
    new RegExp(`^${BASE_URL}/q/`),
  );
  await api(page, "post", `/api/v1/quotes/${quote.id}/close`, { outcome: "approved" }, 200);
  return quote.id as string;
}

async function jobFor(page: Page, title: string, jobTypeId: string | null): Promise<string> {
  const quoteId = await approvedQuote(page, title, jobTypeId);
  const { job } = await api(page, "post", "/api/v1/jobs", { quoteId }, 201, {
    "Idempotency-Key": randomUUID(),
  });
  return job.id as string;
}

async function logged(page: Page, jobId: string, stage: string, minutes: number) {
  const clientId = randomUUID();
  await api(page, "post", `/api/v1/jobs/${jobId}/time-entries`, { clientId, stage, minutes }, 201, {
    "Idempotency-Key": clientId,
  });
}

async function spent(page: Page, jobId: string, kind: "material" | "extra", amountCents: number) {
  await api(
    page,
    "post",
    `/api/v1/jobs/${jobId}/expenses`,
    { kind, name: "Boards from the yard", amountCents, spentOn: "2026-12-01" },
    201,
    { "Idempotency-Key": randomUUID() },
  );
}

const markDone = (page: Page, jobId: string) =>
  api(page, "post", `/api/v1/jobs/${jobId}/status`, { status: "done" }, 200);

/** A job of the kind, worked on (Design 60, Milling 195 minutes), marked done and closed, all by API. */
async function closedByApi(page: Page, title: string, jobTypeId: string | null, milling = 195) {
  const jobId = await jobFor(page, title, jobTypeId);
  await logged(page, jobId, "Design", 60);
  await logged(page, jobId, "Milling", milling);
  await spent(page, jobId, "material", 4500);
  await markDone(page, jobId);
  await api(page, "post", `/api/v1/jobs/${jobId}/close-out`, {}, 201, {
    "Idempotency-Key": randomUUID(),
  });
  return jobId;
}

const buttons = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const saved = (page: Page) =>
  page.getByRole("region", { name: "Your price" }).locator(".bb-bar__status");

test.describe("closing a job out", () => {
  test("see how it is going, review, confirm, and read the frozen result", async ({ page }) => {
    test.setTimeout(120_000);
    await freshShop(page, "closeout");
    const jobId = await jobFor(page, "Walnut dining table", null);
    await logged(page, jobId, "Design", 60);
    await logged(page, jobId, "Milling", 195);
    await spent(page, jobId, "material", 4500);

    // How the job is going, while it is in progress.
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    await expect(page.getByRole("heading", { name: "How the job is going" })).toBeVisible();
    await expect(page.getByText("Over the quote so far: Milling.")).toBeVisible();
    await expect(page.getByRole("list", { name: "Materials and extras so far" })).toContainText(
      "Quoted $132.00. Spent $45.00.",
    );
    await expect(page.getByRole("list", { name: "Materials and extras so far" })).toContainText(
      "$87.00 under",
    );
    await expect(page.getByText("Each hour has paid so far")).toBeVisible();
    // Nothing to press yet: the work has to be marked done first.
    await expect(buttons(page, "Close out this job")).toHaveCount(0);

    await buttons(page, "The work is done").click();
    await expect(page.getByRole("heading", { name: "Close out this job" })).toBeVisible();

    // The review comes first, and nothing is closed by pressing the first button.
    await buttons(page, "Close out this job").click();
    await expect(page.getByRole("heading", { name: "Look this over first" })).toBeVisible();
    const review = page.getByRole("list", { name: "Review: time by stage" });
    await expect(review).toContainText("Quoted 2 h 30 min. Actual 3 h 15 min.");
    await expect(review).toContainText("45 min over");
    await expect(review).toContainText("Quoted 3 h 30 min. Actual 4 h 15 min.");
    await expect(page.getByText("Closing out cannot be undone.")).toBeVisible();
    await expect(page.getByText("$615.20", { exact: true }).first()).toBeVisible();
    await expect(page.locator("dd", { hasText: "$134.16 an hour" })).toBeVisible();
    expect((await api(page, "get", `/api/v1/jobs/${jobId}`, undefined, 200)).job.status).toBe(
      "done",
    );

    // Not yet: back to the first button, still open.
    await buttons(page, "Not yet").click();
    await expect(buttons(page, "Yes, close out this job")).toHaveCount(0);
    await buttons(page, "Close out this job").click();
    await buttons(page, "Yes, close out this job").click();

    // The frozen close-out.
    await expect(page.getByRole("heading", { name: "What this job paid" })).toBeVisible();
    await expect(page.getByText(/Closed on .* \d{4}, .*(AM|PM) E[SD]T\./)).toBeVisible();
    const frozen = page.getByRole("list", { name: "Close-out: time by stage" });
    await expect(frozen).toContainText("Quoted 2 h 30 min. Actual 3 h 15 min.");
    await expect(page.locator("dd", { hasText: "$134.16 an hour" })).toBeVisible();
    await expect(page.getByText("This quote had no kind of work", { exact: false })).toBeVisible();
    // Nothing on it can change: no timer, no time, no close-out, no state buttons.
    for (const name of ["Start", "Add this time", "Close out this job", "The work is done"]) {
      await expect(buttons(page, name)).toHaveCount(0);
    }
    await expect(
      page.getByText("This job is closed, so no more time or expenses can be added."),
    ).toBeVisible();

    // The same after a reload, and on the Jobs tab under its own heading.
    await page.reload();
    await settle(page);
    await expect(page.getByRole("heading", { name: "What this job paid" })).toBeVisible();
    await expect(page.locator("dd", { hasText: "$134.16 an hour" })).toBeVisible();
    await page.goto("/app/jobs");
    await expect(page.getByRole("heading", { name: "Closed", exact: true })).toBeVisible();
    await expect(page.getByRole("list", { name: "Closed" })).toContainText("Walnut dining table");
    const job = (await api(page, "get", `/api/v1/jobs/${jobId}`, undefined, 200)).job;
    expect(job.status).toBe("closed");
    expect(job.closeout.snapshot.closeout.profitPerHourCents).toBe(13416);
  });

  test("a job with no time shows no hourly number, and a job that lost money says so", async ({
    page,
  }) => {
    await freshShop(page, "edges");
    const empty = await jobFor(page, "Nothing logged table", null);
    await markDone(page, empty);
    await page.goto(`/app/jobs/${empty}`);
    await buttons(page, "Close out this job").click();
    await expect(page.getByText("No time was logged", { exact: false }).first()).toBeVisible();
    await buttons(page, "Yes, close out this job").click();
    await expect(page.getByRole("heading", { name: "What this job paid" })).toBeVisible();
    await expect(
      page.getByText("No time was logged, so there is no hourly number.", { exact: false }),
    ).toBeVisible();

    const lost = await jobFor(page, "Lost money table", null);
    await logged(page, lost, "Design", 600);
    await logged(page, lost, "Milling", 600);
    await spent(page, lost, "material", 90000);
    await markDone(page, lost);
    await page.goto(`/app/jobs/${lost}`);
    await buttons(page, "Close out this job").click();
    await expect(page.getByText("This job lost money", { exact: false })).toBeVisible();
    await buttons(page, "Yes, close out this job").click();
    await expect(page.getByRole("heading", { name: "What this job paid" })).toBeVisible();
    await expect(page.getByText(/-\$\d[\d,.]* an hour/).first()).toBeVisible();
  });

  test("closing is held back while time from this phone is still waiting to send", async ({
    page,
    context,
  }) => {
    await freshShop(page, "waiting");
    const jobId = await jobFor(page, "Waiting table", null);
    await logged(page, jobId, "Design", 30);
    await markDone(page, jobId);
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    await context.setOffline(true);
    await page.getByLabel("Hours").first().fill("0");
    await page.getByLabel("Minutes").first().fill("20");
    await page.getByRole("button", { name: "Add this time" }).click();
    await expect(page.getByText("1 entry waiting to send")).toBeVisible();
    await buttons(page, "Close out this job").click();
    await expect(
      page.getByText("Some time is still waiting to send from this phone.", { exact: false }),
    ).toBeVisible();
    await expect(buttons(page, "Yes, close out this job")).toBeDisabled();
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByText(/entr(y|ies) waiting to send/)).toBeHidden();
    await expect(buttons(page, "Yes, close out this job")).toBeEnabled();
  });
});

test.describe("what the jobs taught", () => {
  test("three closed jobs of a kind bring a suggestion; accept it; the next quote uses it once", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await freshShop(page, "lessons");
    const kind = await newKind(page, "Dining table");
    await closedByApi(page, "Table one", kind);
    await closedByApi(page, "Table two", kind);

    // The third job is closed on the screen: the suggestion shows on the closed job.
    const third = await jobFor(page, "Table three", kind);
    await logged(page, third, "Design", 60);
    await logged(page, third, "Milling", 195);
    await markDone(page, third);
    await page.goto(`/app/jobs/${third}`);
    await buttons(page, "Close out this job").click();
    await buttons(page, "Yes, close out this job").click();
    await expect(page.getByRole("heading", { name: "What this job taught you" })).toBeVisible();
    await expect(
      page.getByText("Milling took 1.3 times your own estimate, over 3 closed jobs."),
    ).toBeVisible();
    const offers = page.getByRole("list", { name: "Suggestions for Dining table" });
    await expect(offers).toContainText("Table one (1.3 times)");
    await expect(offers).toContainText("Table two (1.3 times)");
    await expect(offers).toContainText("Table three (1.3 times)");
    // The suggestion changes nothing by itself.
    expect(
      (await api(page, "get", "/api/v1/job-types", undefined, 200)).jobTypes[0].stageMultipliers,
    ).toEqual({});

    // Still there after a reload (it is stored, not worked out in the page).
    await page.reload();
    await settle(page);
    await expect(
      page.getByText("Milling took 1.3 times your own estimate, over 3 closed jobs."),
    ).toBeVisible();

    await page.getByRole("button", { name: "Accept Milling" }).click();
    await expect(
      page.getByRole("list", { name: "Multipliers in use for Dining table" }),
    ).toContainText("x 1.3");
    await expect(page.getByText("No suggestion to make for Dining table right now.")).toBeVisible();
    expect(
      (await api(page, "get", "/api/v1/job-types", undefined, 200)).jobTypes[0].stageMultipliers,
    ).toEqual({ Milling: 1.3 });

    // The More screen shows it too, with nothing waiting.
    await page.goto("/app/more");
    await page.getByRole("link", { name: "What your jobs taught you" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("What your jobs taught you");
    await expect(page.getByText("No suggestion is waiting for you.")).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Multipliers in use for Dining table" }),
    ).toContainText("Milling");

    // The next quote of that kind offers the lesson once.
    const { quote } = await api(page, "post", "/api/v1/quotes", { title: "Next table" }, 201);
    await api(page, "put", `/api/v1/quotes/${quote.id}/draft`, worked("Next table", kind), 200);
    await page.goto(`/app/quotes/${quote.id}`);
    await settle(page);
    const use = page.getByRole("button", { name: "Use what your past jobs taught you" });
    await expect(use).toBeVisible();
    await use.click();
    await expect(page.getByText("Milling: 2 h 30 min became 3 h 15 min.")).toBeVisible();
    await expect(page.getByLabel("Milling hours")).toHaveValue("3");
    await expect(page.getByLabel("Milling minutes")).toHaveValue("15");
    await expect(page.getByLabel("Design hours")).toHaveValue("1");
    await expect(use).toHaveCount(0);
    await expect(saved(page)).toHaveText("Saved");

    // Reopening the saved draft does not offer it again, and the time is not multiplied again.
    await page.reload();
    await settle(page);
    await expect(use).toHaveCount(0);
    await expect(page.getByText("is already used on this quote", { exact: false })).toBeVisible();
    await expect(page.getByLabel("Milling hours")).toHaveValue("3");
    await expect(page.getByLabel("Milling minutes")).toHaveValue("15");
    const stored = (await api(page, "get", `/api/v1/quotes/${quote.id}`, undefined, 200)).quote;
    expect(stored.version.input.lessonsApplied).toEqual({ l2: 1.3 });
    // What the maker typed before the lesson is kept, so suggestions judge their own estimate.
    expect(stored.version.input.rawMinutes).toEqual({ l2: 150 });
    expect(stored.version.result.labourMinutes).toBe(255);
  });

  test("pressing the lessons button twice at once multiplies the time once", async ({ page }) => {
    test.setTimeout(180_000);
    await freshShop(page, "twice");
    const kind = await newKind(page, "Dining table");
    for (const n of ["one", "two", "three"]) await closedByApi(page, `Table ${n}`, kind);
    const [offer] = (await api(page, "get", "/api/v1/suggestions", undefined, 200)).kinds[0].offers;
    await api(page, "post", `/api/v1/suggestions/${offer.id}/decide`, { action: "accept" }, 200);

    const { quote } = await api(page, "post", "/api/v1/quotes", { title: "Pressed twice" }, 201);
    await api(page, "put", `/api/v1/quotes/${quote.id}/draft`, worked("Pressed twice", kind), 200);
    await page.goto(`/app/quotes/${quote.id}`);
    await settle(page);
    await page.getByRole("button", { name: "Use what your past jobs taught you" }).dblclick();
    await expect(page.getByLabel("Milling hours")).toHaveValue("3");
    await expect(page.getByLabel("Milling minutes")).toHaveValue("15");
    await expect(saved(page)).toHaveText("Saved");
    const stored = (await api(page, "get", `/api/v1/quotes/${quote.id}`, undefined, 200)).quote;
    expect(stored.version.result.labourMinutes).toBe(255); // 60 + 195, not 60 + 253.5
  });

  test("change the number, dismiss, and remove a multiplier on the More screen", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await freshShop(page, "manage");
    const table = await newKind(page, "Dining table");
    const bench = await newKind(page, "Hall bench");
    for (const n of ["one", "two", "three"]) {
      await closedByApi(page, `Table ${n}`, table);
      await closedByApi(page, `Bench ${n}`, bench);
    }
    await page.goto("/app/more/lessons");
    await settle(page);
    await expect(page.getByText("2 suggestions are waiting for you.")).toBeVisible();

    // Change the number for the table, then accept it.
    await page.getByRole("button", { name: "Change the number for Milling" }).first().click();
    const box = page.getByLabel("Number to use for Milling");
    await box.fill("1.2345");
    await page.getByRole("button", { name: "Save this number" }).click();
    await expect(page.getByText("Use at most 3 decimal places.")).toBeVisible();
    await box.fill("1.2");
    await page.getByRole("button", { name: "Save this number" }).click();
    await expect(page.getByText("1 suggestion is waiting for you.")).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Multipliers in use for Dining table" }),
    ).toContainText("x 1.2");

    // Dismiss the bench one: nothing is written.
    await page.getByRole("button", { name: "Dismiss Milling" }).click();
    await expect(page.getByText("No suggestion is waiting for you.")).toBeVisible();
    const kinds = (await api(page, "get", "/api/v1/job-types", undefined, 200)).jobTypes;
    expect(kinds.find((k: { name: string }) => k.name === "Hall bench").stageMultipliers).toEqual(
      {},
    );

    // Remove the table's multiplier, behind a question.
    await page.getByRole("button", { name: "Remove Milling" }).click();
    await expect(page.getByText("Take Milling off Dining table?")).toBeVisible();
    await page.getByRole("button", { name: "Keep it" }).click();
    await expect(
      page.getByRole("list", { name: "Multipliers in use for Dining table" }),
    ).toContainText("x 1.2");
    await page.getByRole("button", { name: "Remove Milling" }).click();
    await page.getByRole("button", { name: "Yes, remove it" }).click();
    await expect(
      page.getByRole("list", { name: "Multipliers in use for Dining table" }),
    ).toHaveCount(0);
    const after = (await api(page, "get", "/api/v1/job-types", undefined, 200)).jobTypes;
    expect(after.find((k: { name: string }) => k.name === "Dining table").stageMultipliers).toEqual(
      {},
    );

    // Not offered again at the number already decided on.
    await closedByApi(page, "Table four", table);
    const list = (await api(page, "get", "/api/v1/suggestions", undefined, 200)).kinds;
    expect(
      list.find((k: { kind: { name: string } }) => k.kind.name === "Dining table").offers,
    ).toHaveLength(0);
  });

  test("says plainly when there is nothing to learn from yet", async ({ page }) => {
    await freshShop(page, "nothing");
    await page.goto("/app/more/lessons");
    await expect(page.getByRole("heading", { name: "Nothing to learn from yet" })).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Sweeps: accessibility, 320px wide and twice the text size, with content on the screens.
// ---------------------------------------------------------------------------

const SCREENS: { name: string; open: (page: Page) => Promise<Page> }[] = [
  {
    name: "a job in progress with how it is going",
    open: async (page) => {
      const jobId = await jobFor(page, "A long walnut dining table for the corner", null);
      await logged(page, jobId, "Design", 90);
      await logged(page, jobId, "Milling", 40);
      await spent(page, jobId, "material", 24550);
      await page.goto(`/app/jobs/${jobId}`);
      return page;
    },
  },
  {
    name: "the close-out review",
    open: async (page) => {
      const jobId = await jobFor(page, "A long walnut dining table for the corner", null);
      await logged(page, jobId, "Design", 90);
      await logged(page, jobId, "Milling", 200);
      await spent(page, jobId, "material", 4500);
      await markDone(page, jobId);
      await page.goto(`/app/jobs/${jobId}`);
      await buttons(page, "Close out this job").click();
      await expect(page.getByRole("heading", { name: "Look this over first" })).toBeVisible();
      return page;
    },
  },
  {
    name: "a closed job with a suggestion and a multiplier in use",
    open: async (page) => {
      const kind = await newKind(page, "A long kind of work: dining table");
      await closedByApi(page, "Table with a long name one", kind);
      await closedByApi(page, "Table with a long name two", kind);
      const jobId = await closedByApi(page, "Table with a long name three", kind);
      const [offer] = (await api(page, "get", "/api/v1/suggestions", undefined, 200)).kinds[0]
        .offers;
      await api(page, "post", `/api/v1/suggestions/${offer.id}/decide`, { action: "accept" }, 200);
      // A job that moves the number, so one suggestion waits while a multiplier is in use.
      for (const n of ["four", "five", "six", "seven", "eight"]) {
        await closedByApi(page, `Table with a long name ${n}`, kind, 400);
      }
      await page.goto(`/app/jobs/${jobId}`);
      return page;
    },
  },
  {
    name: "the lessons screen with a suggestion and a multiplier",
    open: async (page) => {
      const kind = await newKind(page, "A long kind of work: dining table");
      for (const n of ["one", "two", "three"]) await closedByApi(page, `Table ${n}`, kind);
      const [offer] = (await api(page, "get", "/api/v1/suggestions", undefined, 200)).kinds[0]
        .offers;
      await api(page, "post", `/api/v1/suggestions/${offer.id}/decide`, { action: "accept" }, 200);
      for (const n of ["four", "five", "six", "seven", "eight"]) {
        await closedByApi(page, `Table ${n}`, kind, 400);
      }
      await page.goto("/app/more/lessons");
      return page;
    },
  },
];

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode, close-out`, () => {
    test.use({ colorScheme: scheme });
    for (const screen of SCREENS) {
      test(`${screen.name} has no serious findings`, async ({ page }) => {
        test.setTimeout(240_000);
        await freshShop(page, "a11yc");
        const checked = await screen.open(page);
        await settle(checked);
        expect(await seriousFindings(checked)).toEqual([]);
      });
    }
  });
}

test.describe("320px wide and twice the text size, close-out", () => {
  test.use({ viewport: { width: 320, height: 568 } });
  for (const screen of SCREENS) {
    test(`${screen.name} fits`, async ({ page }) => {
      test.setTimeout(240_000);
      await freshShop(page, "fitsc");
      const checked = await screen.open(page);
      await settle(checked);
      await expectNoSidewaysScroll(checked);
      await doubleText(checked);
      await expectNoSidewaysScroll(checked);
      await expectNotCutOff(
        checked,
        ".bb-header, .bb-btn, .bb-linklist__row, .bb-items li, .bb-card, .bb-working summary",
      );
    });
  }
});
