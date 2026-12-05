import { randomUUID } from "node:crypto";
import type { Browser, Page } from "@playwright/test";
import {
  BASE_URL,
  expect,
  expectNoSidewaysScroll,
  SAME_ORIGIN,
  settle,
  signIn,
  test,
  uniqueEmail,
} from "./support";

/**
 * Changes to a job, at phone size: the maker starts a change from the job,
 * prices it as a new version of the quote, sends it; the customer sees the
 * whole new quote with what changed and approves it; the job moves to it.
 * And the other way: a change dropped as a draft, and dropped once sent.
 */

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

/** Design 1 h and Milling 2 h 30 min: $615.20 with a $307.60 deposit. */
const worked = (title: string, extras = [{ id: "e1", name: "Delivery", amountCents: 5000 }]) => ({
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
  extras,
  marginPercent: 30,
  finalRounding: "none",
  depositPercent: 50,
  customerLines: [{ description: "A walnut dining table, seats six", quantity: 1, unit: "table" }],
});

/** Saves a draft, taking the server's price (the screen does the same). */
async function saveDraft(page: Page, quoteId: string, body: Record<string, unknown>) {
  const first = await page.request.put(`/api/v1/quotes/${quoteId}/draft`, {
    headers: SAME_ORIGIN,
    data: { ...body, expectedPriceCents: 1 },
  });
  const price =
    first.status() === 409 ? (await first.json()).current.priceCents : body.expectedPriceCents;
  await api(
    page,
    "put",
    `/api/v1/quotes/${quoteId}/draft`,
    { ...body, expectedPriceCents: price },
    200,
  );
}

/** A job from a quote sent and marked approved (the customer said yes in person). */
async function aJob(page: Page, title: string) {
  const { quote } = await api(page, "post", "/api/v1/quotes", { title }, 201);
  await saveDraft(page, quote.id, worked(title));
  await sendFromScreen(page, quote.id);
  await api(page, "post", `/api/v1/quotes/${quote.id}/close`, { outcome: "approved" }, 200);
  const { job } = await api(page, "post", "/api/v1/jobs", { quoteId: quote.id }, 201, {
    "Idempotency-Key": randomUUID(),
  });
  return { quoteId: quote.id as string, jobId: job.id as string };
}

/** Preview and send from the quote's own screens. Returns the link shown once. */
async function sendFromScreen(page: Page, quoteId: string): Promise<string> {
  await page.goto(`/app/quotes/${quoteId}`);
  await page.getByRole("button", { name: "Preview and send" }).click();
  await expect(page).toHaveURL(/\/preview$/);
  await page.getByRole("button", { name: "Send and make the link" }).click();
  const field = page.getByLabel("The link for your customer");
  await expect(field).toHaveValue(new RegExp(`^${BASE_URL}/q/`));
  return field.inputValue();
}

async function customer(browser: Browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  return { context, page: await context.newPage() };
}

const card = (page: Page, title: string) =>
  page
    .locator("section.bb-card")
    .filter({ has: page.getByRole("heading", { name: title, exact: true }) });

/** Starts a change from the job's screen. Lands on the quote's screen. */
async function startFromJob(page: Page, jobId: string, quoteId: string, reason: string) {
  await page.goto(`/app/jobs/${jobId}`);
  await settle(page);
  const change = card(page, "Change this job");
  await expect(change).toBeVisible();
  await change.getByRole("button", { name: "Start a change" }).click();
  await expect(change.getByText("Say what changed, in a few words.")).toBeVisible();
  await change.getByLabel("What changed?").fill(reason);
  await change.getByRole("button", { name: "Start a change" }).click();
  await expect(page).toHaveURL(new RegExp(`/app/quotes/${quoteId}$`));
  await expect(page.getByText(`Why: ${reason}`)).toBeVisible();
}

test.describe("a change to a job", () => {
  test("start it on the job, price it, send it; the customer approves; the job moves to it", async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    await freshShop(page, "change");
    const { quoteId, jobId } = await aJob(page, "Walnut dining table");

    await startFromJob(page, jobId, quoteId, "Add a matching bench");
    await expectNoSidewaysScroll(page);

    // The change is priced like any draft: here, the bench's hardware as one more extra.
    await saveDraft(
      page,
      quoteId,
      worked("Walnut dining table", [
        { id: "e1", name: "Delivery", amountCents: 5000 },
        { id: "e2", name: "Bench hardware", amountCents: 10000 },
      ]),
    );
    const { quote } = await api(page, "get", `/api/v1/quotes/${quoteId}`, undefined, 200);
    const newPrice = quote.version.result.priceCents as number;
    const dollars = (cents: number) =>
      `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    // The job still runs on the first version while the change is a draft.
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    const change = card(page, "Change this job");
    await expect(change.getByText("Not sent yet")).toBeVisible();
    await expect(change).toContainText("Add a matching bench");
    await expect(change).toContainText(`New price${dollars(newPrice)}`);
    await expect(card(page, "This job")).toContainText("$615.20");
    await expect(
      page.getByText(/A change is waiting\. Until your customer approves it/),
    ).toBeVisible();

    // Preview and send: the maker sees what the customer will see.
    await change.getByRole("link", { name: "Change and send it" }).click();
    await expect(page).toHaveURL(new RegExp(`/app/quotes/${quoteId}$`));
    await page.getByRole("button", { name: "Preview and send" }).click();
    await expect(page).toHaveURL(/\/preview$/);
    const what = card(page, "What changed");
    await expect(what).toContainText("Add a matching bench");
    await expect(what).toContainText("Price before$615.20");
    await page.getByRole("button", { name: "Send and make the link" }).click();
    const field = page.getByLabel("The link for your customer");
    await expect(field).toHaveValue(new RegExp(`^${BASE_URL}/q/`));
    const url = await field.inputValue();

    // The customer: the whole new quote, what changed, and no second deposit.
    const c = await customer(browser);
    await c.page.goto(url);
    await settle(c.page);
    await expect(c.page.getByText(/changed the quote for your job/)).toBeVisible();
    const paper = c.page.getByRole("article", { name: "The customer's quote" });
    await expect(paper).toContainText(dollars(newPrice));
    await expect(paper).not.toContainText("Deposit to start");
    const theirs = card(c.page, "What changed");
    await expect(theirs).toContainText("Add a matching bench");
    await expect(theirs).toContainText("Price before$615.20");
    await expect(theirs).toContainText(`Difference${dollars(newPrice - 61520)} more`);
    await expect(c.page.getByRole("heading", { name: "Paying the deposit" })).toHaveCount(0);
    await expectNoSidewaysScroll(c.page);
    await expect(c.page.getByRole("heading", { name: "Approve this change" })).toBeVisible();
    await c.page.getByLabel("Your name").fill("Pat Example");
    await c.page.getByRole("button", { name: "Approve" }).click();
    await expect(c.page.getByText(/You approved this change on/)).toBeVisible();
    await c.context.close();

    // The job is measured against the change from now on.
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    await expect(card(page, "This job")).toContainText(dollars(newPrice));
    await expect(
      page.getByText(/Measured against the changed quote \(version 2\), approved/),
    ).toBeVisible();
    const after = card(page, "Change this job");
    await expect(after.getByRole("list", { name: "Earlier changes" })).toContainText("Version 2");
    await expect(after.getByRole("list", { name: "Earlier changes" })).toContainText("Approved");
    await expect(after.getByLabel("What changed?")).toBeVisible();
    await expectNoSidewaysScroll(page);
  });

  test("drop a draft change, then drop a sent one: the job keeps its version and the link stops", async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    await freshShop(page, "dropchange");
    const { quoteId, jobId } = await aJob(page, "Cherry bookcase");

    // A draft: the builder points back to the job, where it is dropped.
    await startFromJob(page, jobId, quoteId, "Two more shelves");
    await card(page, "Not going ahead?").getByRole("link", { name: "Open the job" }).click();
    await expect(page).toHaveURL(new RegExp(`/app/jobs/${jobId}$`));
    await settle(page);
    let change = card(page, "Change this job");
    await change.getByRole("button", { name: "Drop this change" }).click();
    await expect(change.getByText(/Drop this change\? It is deleted/)).toBeVisible();
    await change.getByRole("button", { name: "Keep it" }).click();
    await change.getByRole("button", { name: "Drop this change" }).click();
    await change.getByRole("button", { name: "Yes, drop this change" }).click();
    await expect(
      change.getByText("The change is dropped. The job keeps the version it has."),
    ).toBeVisible();
    await expect(change.getByLabel("What changed?")).toBeVisible();
    expect((await api(page, "get", `/api/v1/quotes/${quoteId}`, undefined, 200)).quote.status).toBe(
      "approved",
    );

    // A sent one: the customer has the link, then the maker drops it.
    await startFromJob(page, jobId, quoteId, "Glass doors");
    const url = await sendFromScreen(page, quoteId);
    const c = await customer(browser);
    await c.page.goto(url);
    await expect(c.page.getByRole("heading", { name: "Approve this change" })).toBeVisible();

    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    change = card(page, "Change this job");
    await expect(change.getByText("Waiting on your customer")).toBeVisible();
    await change.getByRole("button", { name: "Drop this change" }).click();
    await expect(change.getByText(/Its link stops working/)).toBeVisible();
    await change.getByRole("button", { name: "Yes, drop this change" }).click();
    await expect(
      change.getByText("The change is dropped. The job keeps the version it has."),
    ).toBeVisible();
    const earlier = change.getByRole("list", { name: "Earlier changes" });
    // The dropped draft was deleted, so this change took its number.
    await expect(earlier).toContainText("Version 2");
    await expect(earlier).toContainText("Dropped");
    await expect(card(page, "This job")).toContainText("$615.20");
    await expectNoSidewaysScroll(page);

    // The customer's link has stopped working.
    const gone = await c.page.goto(url);
    expect(gone?.status()).toBe(404);
    await expect(c.page.getByRole("heading", { name: "This link is not active" })).toBeVisible();
    await c.context.close();
  });
  test("the shop marked it approved by hand: the customer's page says so, and shows no form while a change is being written", async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    await freshShop(page, "byhandpage");
    const { quote } = await api(page, "post", "/api/v1/quotes", { title: "Cherry desk" }, 201);
    await saveDraft(page, quote.id, worked("Cherry desk"));
    const link = await sendFromScreen(page, quote.id);
    const c = await customer(browser);

    // Sent, nobody has settled it: the form, and no line about the shop.
    await c.page.goto(link);
    await expect(c.page.getByRole("button", { name: "Approve" })).toBeVisible();
    await expect(c.page.getByText(/The shop marked this quote as approved/)).toHaveCount(0);

    // The customer said yes in person. They can still approve it themselves, so the form stays.
    await api(page, "post", `/api/v1/quotes/${quote.id}/close`, { outcome: "approved" }, 200);
    await c.page.reload();
    await expect(c.page.getByText("The shop marked this quote as approved.")).toBeVisible();
    await expect(c.page.getByLabel("Your name")).toBeVisible();
    await expect(c.page.getByRole("button", { name: "Approve" })).toBeVisible();

    // A job starts and the shop writes a change: approving through this link would be
    // refused, so the page shows no form and says where things stand.
    const { job } = await api(page, "post", "/api/v1/jobs", { quoteId: quote.id }, 201, {
      "Idempotency-Key": randomUUID(),
    });
    await startFromJob(page, job.id, quote.id, "Add a drawer");
    await c.page.reload();
    await expect(c.page.getByText("The shop marked this quote as approved.")).toBeVisible();
    await expect(c.page.getByLabel("Your name")).toHaveCount(0);
    await expect(c.page.getByRole("button", { name: "Approve" })).toHaveCount(0);
    await expectNoSidewaysScroll(c.page);
    await c.context.close();
  });
});
