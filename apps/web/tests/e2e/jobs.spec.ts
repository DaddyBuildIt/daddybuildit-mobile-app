import { randomUUID } from "node:crypto";
import type { Browser, Page } from "@playwright/test";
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
  watchProblems,
} from "./support";

/**
 * Jobs: starting one from an approved quote, the timer (with Playwright's
 * clock, so nothing really waits), time with no signal, fixing an entry,
 * expenses with a receipt photo, the deposit, and the state of the job.
 */

// A real 1 by 1 PNG, the size of a receipt photo in a test.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const api = async (
  page: Page,
  method: "get" | "post" | "put",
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

/** A new shop at the worked example's rate, signed in in `page`. */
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

/** Design 1 h and Milling 2 h 30 min: $615.20, deposit $307.60. */
const worked = (title: string) => ({
  title,
  customerId: null,
  jobTypeId: null,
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

/** A quote sent through the screens, then marked approved (the customer said yes in person). */
async function approvedQuote(page: Page, title: string): Promise<string> {
  const { quote } = await api(page, "post", "/api/v1/quotes", { title }, 201);
  await api(page, "put", `/api/v1/quotes/${quote.id}/draft`, worked(title), 200);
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

/** An approved quote with a job already started from it, through the API. */
async function jobFor(page: Page, title: string): Promise<{ quoteId: string; jobId: string }> {
  const quoteId = await approvedQuote(page, title);
  const { job } = await api(page, "post", "/api/v1/jobs", { quoteId }, 201, {
    "Idempotency-Key": randomUUID(),
  });
  return { quoteId, jobId: job.id as string };
}

/** Time logged through the API, the way the phone's outbox sends it. */
async function logged(page: Page, jobId: string, stage: string, minutes: number, note?: string) {
  const clientId = randomUUID();
  const { entry } = await api(
    page,
    "post",
    `/api/v1/jobs/${jobId}/time-entries`,
    { clientId, stage, minutes, ...(note ? { note } : {}) },
    201,
    { "Idempotency-Key": clientId },
  );
  return entry.id as string;
}

const entries = (page: Page) => page.getByRole("list", { name: "Time entries" });
const stageList = (page: Page) => page.getByRole("list", { name: "Time by stage" });

test.describe("a job from an approved quote", () => {
  test("start it, run the timer on a fake clock, stop it and see the entry once", async ({
    page,
  }) => {
    await page.clock.install();
    await freshShop(page, "timer");
    const quoteId = await approvedQuote(page, "Walnut dining table");
    const problems = watchProblems(page);

    // The sent quote screen offers to start the job.
    await page.goto(`/app/quotes/${quoteId}`);
    await expect(page.getByText("It is ready to start as a job.")).toBeVisible();
    await page.getByRole("button", { name: "Start the job" }).click();
    await expect(page).toHaveURL(/\/app\/jobs\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Walnut dining table");
    const jobUrl = page.url();

    // The quote screen now opens the job instead.
    await page.goto(`/app/quotes/${quoteId}`);
    await expect(page.getByRole("button", { name: "Start the job" })).toHaveCount(0);
    await page.getByRole("link", { name: "Open the job" }).click();
    await expect(page).toHaveURL(jobUrl);

    // A fresh job: the stages of the quote, nothing logged.
    await expect(stageList(page)).toContainText("Design");
    await expect(stageList(page)).toContainText("Quoted 2 h 30 min. Logged 0 min.");
    await expect(
      page.getByText("No time logged yet. Start the timer or add time by hand."),
    ).toBeVisible();
    await expect(page.getByText("Deposit $307.60")).toBeVisible();

    // Start the timer on Milling; an hour and twelve minutes pass.
    await page.getByLabel("Stage", { exact: true }).first().selectOption("Milling");
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await expect(page.getByText("Running on Milling.")).toBeVisible();
    await expect(page.getByRole("timer", { name: "Time so far" })).toHaveText("0 min");
    await page.clock.fastForward("01:12:00");
    await expect(page.getByRole("timer", { name: "Time so far" })).toHaveText("1 h 12 min");

    // Today shows it too, with a Stop of its own.
    await page.goto("/app");
    await expect(
      page.getByText(/Timer running: Milling on Walnut dining table, 1 h 12 min/),
    ).toBeVisible();
    await page.goto(jobUrl);
    await expect(page.getByRole("timer", { name: "Time so far" })).toHaveText("1 h 12 min");

    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(
      page.getByText("1 h 12 min on Milling saved on this phone. It is sent when there is signal."),
    ).toBeVisible();
    await expect(entries(page).getByRole("listitem")).toHaveCount(1);
    await expect(entries(page)).toContainText("Milling");
    await expect(entries(page)).toContainText("1 h 12 min");
    await expect(stageList(page)).toContainText("Quoted 2 h 30 min. Logged 1 h 12 min.");
    await expect(stageList(page)).toContainText("1 h 18 min left");

    // Sent once: the same after a reload, and the job is now in progress.
    await page.reload();
    await settle(page);
    await expect(entries(page).getByRole("listitem")).toHaveCount(1);
    await expect(page.getByText("In progress", { exact: true }).first()).toBeVisible();
    const job = (await api(page, "get", `/api/v1/jobs/${jobUrl.split("/").pop()}`, undefined, 200))
      .job;
    expect(job.entries).toHaveLength(1);
    expect(job.entries[0]).toMatchObject({ stage: "Milling", minutes: 72 });
    expect(job.status).toBe("in_progress");

    // The Jobs tab and Today list it with the time logged.
    await page.goto("/app/jobs");
    await expect(page.getByRole("list", { name: "In progress" })).toContainText(
      "Walnut dining table",
    );
    await expect(page.getByRole("list", { name: "In progress" })).toContainText(
      "1 h 12 min logged",
    );
    await page.goto("/app");
    await expect(page.getByRole("list", { name: "In progress" })).toContainText(
      "1 h 12 min logged",
    );
    await expect(page.getByText(/Timer running/)).toHaveCount(0);
    expect(problems.filter((p) => !/ERR_ABORTED/.test(p))).toEqual([]);
  });

  test("Today and the Jobs tab start the job, and say what a job is when there are none", async ({
    page,
  }) => {
    await freshShop(page, "ready");
    await page.goto("/app/jobs");
    await expect(page.getByRole("heading", { name: "No jobs yet" })).toBeVisible();
    await expect(page.getByText(/When a customer approves a quote/)).toBeVisible();

    const quoteId = await approvedQuote(page, "Cherry bench");
    await page.goto("/app");
    const ready = page.getByRole("list", { name: "Approved, ready to start" });
    await expect(ready).toContainText("Cherry bench");
    await expect(ready).toContainText("$615.20");
    await page.goto("/app/jobs");
    const tab = page.getByRole("list", { name: "Ready to start" });
    await expect(tab).toContainText("Cherry bench");
    await tab.getByRole("button", { name: "Start the job" }).click();
    await expect(page).toHaveURL(/\/app\/jobs\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Cherry bench");

    // Starting again (another tab, a double tap) opens the same job.
    const jobUrl = page.url();
    await page.goto(`/app/quotes/${quoteId}`);
    await expect(page.getByRole("link", { name: "Open the job" })).toBeVisible();
    await page.goto("/app/jobs");
    await expect(page.getByRole("list", { name: "In progress" })).toContainText("Cherry bench");
    await expect(page.getByRole("list", { name: "In progress" })).toContainText(
      "No time logged yet",
    );
    await expect(page.getByRole("list", { name: "Ready to start" })).toHaveCount(0);
    const again = await page.request.post("/api/v1/jobs", {
      headers: { ...SAME_ORIGIN, "Idempotency-Key": randomUUID() },
      data: { quoteId },
    });
    expect(again.status()).toBe(409);
    expect(jobUrl).toContain((await again.json()).jobId);
  });

  test("another timer running on another job is named, and can be stopped from here", async ({
    page,
  }) => {
    await page.clock.install();
    await freshShop(page, "twojobs");
    const one = await jobFor(page, "First table");
    const two = await jobFor(page, "Second table");
    await page.goto(`/app/jobs/${one.jobId}`);
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await expect(page.getByText("Running on Design.")).toBeVisible();
    await page.clock.fastForward("00:10:00");

    await page.goto(`/app/jobs/${two.jobId}`);
    await expect(
      page.getByText(
        "A timer is running on First table, on Design. Stop it before you start one here.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Start", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Stop that timer" }).click();
    await expect(
      page.getByText("10 min on Design saved on this phone. It is sent when there is signal."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible();
    // The ten minutes went to the first job.
    await expect(async () => {
      const first = (await api(page, "get", `/api/v1/jobs/${one.jobId}`, undefined, 200)).job;
      expect(first.totals.loggedMinutes).toBe(10);
    }).toPass();
    const second = (await api(page, "get", `/api/v1/jobs/${two.jobId}`, undefined, 200)).job;
    expect(second.totals.loggedMinutes).toBe(0);
  });

  test("with no signal, time is saved on the phone, said so, and sent once when the signal returns", async ({
    page,
    context,
  }) => {
    await page.clock.install();
    await freshShop(page, "offline");
    const { jobId } = await jobFor(page, "Offline table");
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);

    await context.setOffline(true);
    // Time by hand, with no signal.
    await page.getByLabel("Hours").first().fill("0");
    await page.getByLabel("Minutes").first().fill("20");
    await page.getByRole("button", { name: "Add this time" }).click();
    await expect(page.getByText("1 entry waiting to send")).toBeVisible();
    await expect(
      page.getByText("No signal. Your time is saved on this phone and will send by itself."),
    ).toBeVisible();
    await expect(
      page.getByText("20 min on Design saved on this phone. It is sent when there is signal."),
    ).toBeVisible();

    // The timer too: start it, thirty minutes pass, stop it.
    await page.getByLabel("Stage", { exact: true }).first().selectOption("Milling");
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await expect(page.getByText("Running on Milling.")).toBeVisible();
    await page.clock.fastForward("00:30:00");
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.getByText("2 entries waiting to send")).toBeVisible();

    // Both show as waiting, and the totals count them, marked.
    await expect(entries(page).getByText("Waiting to send")).toHaveCount(2);
    await expect(stageList(page)).toContainText("Includes 20 min waiting to send.");
    await expect(stageList(page)).toContainText("Includes 30 min waiting to send.");
    await expect(stageList(page)).toContainText("Logged 30 min.");

    // Back online: sent, and each entry is on the list once, also after a reload.
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByText(/entr(y|ies) waiting to send/)).toBeHidden();
    await expect(entries(page).getByRole("listitem")).toHaveCount(2);
    await page.reload();
    await settle(page);
    await expect(entries(page).getByRole("listitem")).toHaveCount(2);
    await expect(page.getByText(/entr(y|ies) waiting to send/)).toBeHidden();
    const job = (await api(page, "get", `/api/v1/jobs/${jobId}`, undefined, 200)).job;
    expect(job.entries.map((e: { minutes: number }) => e.minutes).sort()).toEqual([20, 30]);
    expect(job.totals.loggedMinutes).toBe(50);
  });

  test("an entry the job will not take is listed with the server's words and can be removed", async ({
    page,
  }) => {
    await freshShop(page, "refused");
    const { jobId } = await jobFor(page, "Refused table");
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    // Cancel the job in another tab, so the page still open does not know.
    await api(page, "post", `/api/v1/jobs/${jobId}/status`, { status: "cancelled" }, 200);
    await page.getByLabel("Minutes").first().fill("15");
    await page.getByRole("button", { name: "Add this time" }).click();
    await expect(page.getByText("1 entry could not be saved")).toBeVisible();
    await expect(
      page.getByText("This job was cancelled, so no more time can be added."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Remove" }).click();
    await expect(page.getByText("1 entry could not be saved")).toBeHidden();
  });

  test("fix an entry: the old one is struck through and marked replaced, and it can be taken out", async ({
    page,
  }) => {
    await freshShop(page, "fix");
    const { jobId } = await jobFor(page, "Fix table");
    await logged(page, jobId, "Design", 90, "Sketched the legs");
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    await expect(stageList(page)).toContainText("Quoted 1 h. Logged 1 h 30 min.");
    await expect(stageList(page)).toContainText("30 min over");

    await page.getByRole("button", { name: "Fix this entry" }).click();
    await page.getByLabel("Hours").nth(1).fill("0");
    await page.getByLabel("Minutes").nth(1).fill("45");
    await page.getByRole("button", { name: "Save the fix" }).click();
    await expect(entries(page).getByRole("listitem")).toHaveCount(2);
    const old = entries(page).locator("s").first();
    await expect(old).toBeVisible();
    await expect(entries(page).getByText("Replaced")).toBeVisible();
    await expect(entries(page).getByText("Fixed")).toBeVisible();
    await expect(stageList(page)).toContainText("Logged 45 min.");
    await expect(stageList(page)).toContainText("15 min left");

    // The newer entry can be taken out with 0 minutes; the record stays.
    await page.getByRole("button", { name: "Fix this entry" }).click();
    await page.getByRole("button", { name: "Take this entry out" }).click();
    await expect(entries(page).getByRole("listitem")).toHaveCount(3);
    await expect(entries(page).getByText("Taken out")).toBeVisible();
    await expect(stageList(page)).toContainText("Logged 0 min.");
    await page.reload();
    await settle(page);
    await expect(entries(page).getByRole("listitem")).toHaveCount(3);
    await expect(entries(page).getByText("Replaced")).toHaveCount(2);
  });

  test("expenses: add one with a receipt photo, open the photo, change it, remove it", async ({
    page,
    context,
  }) => {
    await freshShop(page, "expense");
    const { jobId } = await jobFor(page, "Expense table");
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    await expect(page.getByText("Nothing spent yet.")).toBeVisible();

    await page.getByRole("button", { name: "Add an expense" }).click();
    // A bad amount is said in plain words, next to the box.
    await page.getByLabel("What was it for").fill("Walnut boards");
    await page.getByLabel("What it cost").fill("12.345");
    await page.getByRole("button", { name: "Save the expense" }).click();
    await expect(page.getByText("Use at most 2 decimal places, like 12.50.")).toBeVisible();
    await page.getByLabel("What it cost").fill("245.50");
    await page.getByLabel("The day you bought it").fill("2026-12-01");
    await page.getByLabel("A receipt photo (optional)").setInputFiles({
      name: "whatever.pdf",
      mimeType: "application/pdf",
      buffer: PNG,
    });
    await page.getByRole("button", { name: "Save the expense" }).click();

    const list = page.getByRole("list", { name: "Expenses" });
    await expect(list).toContainText("Walnut boards");
    await expect(list).toContainText("$245.50");
    await expect(list).toContainText("Dec 1, 2026");
    await expect(
      page.getByRole("list", { name: "Materials and extras so far" }).getByText("Materials", {
        exact: true,
      }),
    ).toBeVisible();

    // The receipt opens, as a picture, from a signed-in route only.
    const link = list.getByRole("link", { name: "See the receipt for Walnut boards" });
    const href = (await link.getAttribute("href"))!;
    expect(href).toMatch(/^\/api\/v1\/files\/[0-9a-f-]{36}$/);
    const raw = await page.request.get(href);
    expect(raw.status()).toBe(200);
    expect(raw.headers()["content-type"]).toBe("image/png");
    expect(raw.headers()["x-content-type-options"]).toBe("nosniff");
    expect(raw.headers()["content-disposition"]).toBe('inline; filename="receipt.png"');
    expect(raw.headers()["cache-control"]).toBe("private, no-store");
    expect(Buffer.compare(await raw.body(), PNG)).toBe(0);
    const [popup] = await Promise.all([context.waitForEvent("page"), link.click()]);
    await popup.waitForLoadState();
    expect(popup.url()).toBe(`${BASE_URL}${href}`);
    await expect(popup.locator("img")).toHaveCount(1);
    await popup.close();

    // An extra, and the totals by kind.
    await page.getByRole("button", { name: "Add an expense" }).click();
    await page.getByLabel("What was it for").fill("Delivery");
    await page.getByLabel("What it cost").fill("30");
    await page.getByLabel("Is it a material or an extra").selectOption("extra");
    await page.getByRole("button", { name: "Save the expense" }).click();
    await expect(list).toContainText("Delivery");
    await expect(page.locator("dl.bb-rows").filter({ hasText: "Extras" }).first()).toContainText(
      "$30.00",
    );
    await expect(page.locator("dl.bb-rows").filter({ hasText: "Materials" }).first()).toContainText(
      "$245.50",
    );

    // Edit, then remove behind a question.
    await page.getByRole("button", { name: "Edit Walnut boards" }).click();
    await page.getByLabel("What it cost").fill("250");
    await page.getByRole("button", { name: "Save the change" }).click();
    await expect(list).toContainText("$250.00");
    await page.getByRole("button", { name: "Remove Walnut boards" }).click();
    await expect(page.getByText("Remove this expense? Its receipt photo goes too.")).toBeVisible();
    await page.getByRole("button", { name: "Keep it" }).click();
    await expect(list).toContainText("Walnut boards");
    await page.getByRole("button", { name: "Remove Walnut boards" }).click();
    await page.getByRole("button", { name: "Yes, remove it" }).click();
    await expect(list).not.toContainText("Walnut boards");
    // The photo went with it.
    expect((await page.request.get(href)).status()).toBe(404);
  });

  test("the deposit: mark it received, undo it, and copy the payment link", async ({
    page,
    context,
  }) => {
    await freshShop(page, "deposit");
    await api(
      page,
      "put",
      "/api/v1/shop/quote-settings",
      { paymentLink: "https://pay.example.com/demo-joinery", quoteValidDays: 30 },
      200,
    );
    const { jobId } = await jobFor(page, "Deposit table");
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    await expect(page.getByRole("heading", { name: "Deposit $307.60" })).toBeVisible();
    await expect(page.getByText("Not received yet.")).toBeVisible();
    await expect(page.getByText("Benchbook never takes the money.")).toBeVisible();
    await expect(page.getByText("https://pay.example.com/demo-joinery")).toBeVisible();

    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE_URL });
    await page.getByRole("button", { name: "Copy the payment link" }).click();
    await expect(
      page.getByText("Copied. Paste it into a text or an email to your customer."),
    ).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      "https://pay.example.com/demo-joinery",
    );

    await page.getByLabel("A note (optional)").last().fill("Paid by card");
    await page.getByRole("button", { name: "Mark as received" }).click();
    await expect(page.getByText(/Received on [A-Z][a-z]{2} \d{1,2}, \d{4}\./)).toBeVisible();
    await expect(page.getByText("Note: Paid by card")).toBeVisible();
    await page.reload();
    await settle(page);
    await expect(page.getByText(/Received on /)).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("Not received yet.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Mark as received" })).toBeVisible();
  });

  test("the state: done, back to in progress, and cancel behind a question", async ({ page }) => {
    await freshShop(page, "state");
    const { jobId } = await jobFor(page, "State table");
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    await expect(page.getByRole("heading", { name: "Close out this job" })).toHaveCount(0);

    await page.getByRole("button", { name: "The work is done" }).click();
    await expect(page.getByRole("heading", { name: "Close out this job" })).toBeVisible();
    await expect(page.getByText(/Closing out shows what this job really paid/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Close out this job" })).toBeVisible();
    await page.goto("/app/jobs");
    await expect(page.getByRole("list", { name: "Work done, not closed out" })).toContainText(
      "State table",
    );
    await page.goBack();
    await settle(page);
    await page.getByRole("button", { name: "Back to in progress" }).click();
    await expect(page.getByRole("heading", { name: "Close out this job" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "The work is done" })).toBeVisible();

    await page.getByRole("button", { name: "Cancel this job" }).click();
    await expect(
      page.getByText(/Cancel this job\? It takes no more time or expenses/),
    ).toBeVisible();
    await page.getByRole("button", { name: "Keep this job" }).click();
    await expect(page.getByRole("button", { name: "The work is done" })).toBeVisible();
    await page.getByRole("button", { name: "Cancel this job" }).click();
    await page.getByRole("button", { name: "Yes, cancel this job" }).click();
    await expect(page.getByRole("heading", { name: "This job was cancelled" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add an expense" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add this time" })).toHaveCount(0);

    // Folded away on the Jobs tab.
    await page.goto("/app/jobs");
    await expect(page.getByText("Cancelled (1)")).toBeVisible();
    await expect(page.getByRole("list", { name: "In progress" })).toHaveCount(0);
  });

  test("another shop's person cannot open the job or the receipt: both are 404", async ({
    page,
    browser,
  }) => {
    await freshShop(page, "owner");
    const { jobId } = await jobFor(page, "Private table");
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    await page.getByRole("button", { name: "Add an expense" }).click();
    await page.getByLabel("What was it for").fill("Boards");
    await page.getByLabel("What it cost").fill("40");
    await page.getByLabel("A receipt photo (optional)").setInputFiles({
      name: "r.png",
      mimeType: "image/png",
      buffer: PNG,
    });
    await page.getByRole("button", { name: "Save the expense" }).click();
    const href = (await page
      .getByRole("link", { name: "See the receipt for Boards" })
      .getAttribute("href"))!;
    expect((await page.request.get(href)).status()).toBe(200);

    const other = await browser.newContext();
    const stranger = await other.newPage();
    await signIn(stranger.request, uniqueEmail("stranger"), { shopName: "Other Demo Joinery" });
    const job = await stranger.goto(`/app/jobs/${jobId}`);
    expect(job?.status()).toBe(404);
    await expect(
      stranger.getByRole("heading", { name: "We could not find that page" }),
    ).toBeVisible();
    await expect(stranger.getByText("Private table")).toHaveCount(0);
    expect((await stranger.request.get(href)).status()).toBe(404);
    expect((await stranger.request.get(`/api/v1/jobs/${jobId}`)).status()).toBe(404);
    const noSignIn = await browser.newContext();
    expect((await noSignIn.request.get(`${BASE_URL}${href}`)).status()).toBe(401);
    await noSignIn.close();
    await other.close();
  });
});

// ---------------------------------------------------------------------------
// Sweeps: accessibility, 320px wide and twice the text size, with content on the screens.
// ---------------------------------------------------------------------------

const SCREENS: { name: string; open: (page: Page, browser: Browser) => Promise<Page> }[] = [
  {
    name: "the job screen with content on it",
    open: async (page) => {
      const { jobId } = await jobFor(page, "A long walnut dining table for the corner");
      await api(
        page,
        "put",
        "/api/v1/shop/quote-settings",
        {
          paymentLink: "https://pay.example.com/a-long-demo-payment-link-for-checks",
          quoteValidDays: 30,
        },
        200,
      );
      const first = await logged(page, jobId, "Design", 90, "Sketched the legs");
      await logged(page, jobId, "Milling", 40);
      const fixId = randomUUID();
      await api(
        page,
        "post",
        `/api/v1/jobs/${jobId}/time-entries/${first}/replace`,
        { clientId: fixId, stage: "Design", minutes: 75 },
        201,
        { "Idempotency-Key": fixId },
      );
      const upload = await page.request.post(`/api/v1/jobs/${jobId}/receipts`, {
        headers: { Origin: BASE_URL, "Content-Type": "image/png" },
        data: PNG,
      });
      expect(upload.status()).toBe(201);
      await api(
        page,
        "post",
        `/api/v1/jobs/${jobId}/expenses`,
        {
          kind: "material",
          name: "Walnut boards from the lumber yard",
          amountCents: 24550,
          spentOn: "2026-12-01",
          receiptFileId: (await upload.json()).fileId,
        },
        201,
        { "Idempotency-Key": randomUUID() },
      );
      await api(
        page,
        "post",
        `/api/v1/jobs/${jobId}/deposit`,
        { received: true, note: "Paid by card" },
        200,
      );
      await page.goto(`/app/jobs/${jobId}`);
      return page;
    },
  },
  {
    name: "the Jobs tab with a job and a quote ready to start",
    open: async (page) => {
      await jobFor(page, "Working table");
      await approvedQuote(page, "Waiting table");
      await page.goto("/app/jobs");
      return page;
    },
  },
];

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode, jobs`, () => {
    test.use({ colorScheme: scheme });
    for (const screen of SCREENS) {
      test(`${screen.name} has no serious findings`, async ({ page, browser }) => {
        await freshShop(page, "a11yj");
        const checked = await screen.open(page, browser);
        await settle(checked);
        expect(await seriousFindings(checked)).toEqual([]);
      });
    }
  });
}

test.describe("320px wide and twice the text size, jobs", () => {
  test.use({ viewport: { width: 320, height: 568 } });
  for (const screen of SCREENS) {
    test(`${screen.name} fits`, async ({ page, browser }) => {
      await freshShop(page, "fitsj");
      const checked = await screen.open(page, browser);
      await settle(checked);
      await expectNoSidewaysScroll(checked);
      await doubleText(checked);
      await expectNoSidewaysScroll(checked);
      await expectNotCutOff(
        checked,
        ".bb-header, .bb-btn, .bb-linklist__row, .bb-items li, .bb-card, .bb-clock",
      );
    });
  }
});
