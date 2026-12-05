import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import {
  BASE_URL,
  doubleText,
  expect,
  expectNoSidewaysScroll,
  SAME_ORIGIN,
  seriousFindings,
  settle,
  signIn,
  test,
  uniqueEmail,
} from "./support";

/**
 * The one-tap facts on their screens: why a quote was lost, whether the customer
 * opened it, why a job ran over and where a customer came from, and the three
 * sections of Your numbers that read them. Runs on the phone, phone-small and
 * desktop projects, so the 390 and 320 wide checks come from the projects.
 */

const card = (page: Page, name: string) =>
  page.locator("section", { has: page.getByRole("heading", { level: 2, name, exact: true }) });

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

async function freshShop(page: Page, label: string, shopName: string) {
  await signIn(page.request, uniqueEmail(label), { shopName });
  // $71.04 an hour, which every quote below is priced at.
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

/** Design 1 h and Milling 2 h 30 min quoted (3 h 30 min): $615.20. */
const worked = (title: string, customerId: string | null) => ({
  title,
  customerId,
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

/** A quote sent through the screens. Returns its id and the customer's link. */
async function sentQuote(page: Page, title: string, customerId: string | null = null) {
  const { quote } = await api(page, "post", "/api/v1/quotes", { title }, 201);
  await api(page, "put", `/api/v1/quotes/${quote.id}/draft`, worked(title, customerId), 200);
  await page.goto(`/app/quotes/${quote.id}`);
  await page.getByRole("button", { name: "Preview and send" }).click();
  await expect(page).toHaveURL(/\/preview$/);
  await page.getByRole("button", { name: "Send and make the link" }).click();
  const field = page.getByLabel("The link for your customer");
  await expect(field).toHaveValue(new RegExp(`^${BASE_URL}/q/`));
  return { id: quote.id as string, url: await field.inputValue() };
}

/** The sweeps every screen gets: no sideways scroll, no serious findings in light and dark, and large text. */
async function sweep(page: Page, what: string) {
  await expectNoSidewaysScroll(page);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    expect(await seriousFindings(page), `${what}, ${scheme} mode`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await doubleText(page);
  await expectNoSidewaysScroll(page);
  await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
}

test.describe("one-tap facts", () => {
  test("lose a quote with a reason, see it on the quote and in the numbers", async ({ page }) => {
    test.setTimeout(240_000);
    await freshShop(page, "lost", "Lost Demo Joinery");
    const first = await sentQuote(page, "Walnut table");
    const second = await sentQuote(page, "Oak bench");

    // The first is lost with a reason: one row of optional choices, nothing chosen to begin with.
    await page.goto(`/app/quotes/${first.id}`);
    await settle(page);
    await page.getByRole("button", { name: "They said no" }).click();
    const group = page.getByRole("group", { name: "Why did they say no?" });
    await expect(group.getByRole("radio")).toHaveCount(6);
    await expect(group.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(page.getByText("Optional. You can skip this.")).toBeVisible();
    await group.getByLabel("Price", { exact: true }).check();
    await sweep(page, "declining a quote");
    await page.getByRole("button", { name: "Yes, they said no" }).click();
    await expect(page.getByText("Why they said no:")).toBeVisible();
    await expect(card(page, "Marked declined")).toContainText("Price");
    expect(
      (await api(page, "get", `/api/v1/quotes/${first.id}`, undefined, 200)).quote,
    ).toMatchObject({ lostReason: "price" });

    // The second is lost without choosing anything.
    await page.goto(`/app/quotes/${second.id}`);
    await settle(page);
    await page.getByRole("button", { name: "They said no" }).click();
    await page.getByRole("button", { name: "Yes, they said no" }).click();
    await expect(card(page, "Marked declined")).toBeVisible();
    await expect(page.getByText("Why they said no:")).toHaveCount(0);

    // Your numbers: the reason, its money, and a "No reason given" row.
    await page.goto("/app/more/numbers");
    await settle(page);
    const lost = card(page, "Why quotes were lost");
    await expect(lost).toContainText("You lost 2 quotes in the last 90 days, worth $1,230.40");
    const list = lost.getByRole("list", { name: "Why quotes were lost" });
    await expect(list).toContainText("Price");
    await expect(list).toContainText("1 quote, $615.20");
    await expect(list).toContainText("No reason given");
    await sweep(page, "your numbers, lost quotes");

    // The period picker is followed: the same page for a longer time.
    await page.getByRole("link", { name: "All time" }).click();
    await expect(card(page, "Why quotes were lost")).toContainText("so far");
  });

  test("a job that ran over: ask why, keep it, and see it in the numbers", async ({ page }) => {
    test.setTimeout(240_000);
    await freshShop(page, "over", "Over Demo Joinery");
    const { id: quoteId } = await sentQuote(page, "Walnut table");
    await api(page, "post", `/api/v1/quotes/${quoteId}/close`, { outcome: "approved" }, 200);
    const { job } = await api(page, "post", "/api/v1/jobs", { quoteId }, 201, {
      "Idempotency-Key": randomUUID(),
    });
    // 3 h 30 min quoted; 4 h 20 min logged is 50 minutes over.
    for (const [stage, minutes] of [
      ["Design", 80],
      ["Milling", 180],
    ] as const) {
      const clientId = randomUUID();
      await api(
        page,
        "post",
        `/api/v1/jobs/${job.id}/time-entries`,
        { clientId, stage, minutes },
        201,
        { "Idempotency-Key": clientId },
      );
    }
    await api(page, "post", `/api/v1/jobs/${job.id}/status`, { status: "done" }, 200);

    await page.goto(`/app/jobs/${job.id}`);
    await settle(page);
    await page.getByRole("button", { name: "Close out this job" }).click();
    const group = page.getByRole("group", { name: "Why did it run over?" });
    await expect(group.getByRole("radio")).toHaveCount(6);
    await expect(group.getByRole("radio", { checked: true })).toHaveCount(0);
    await group.getByLabel("Interruptions", { exact: true }).check();
    await sweep(page, "close-out");
    await page.getByRole("button", { name: "Yes, close out this job" }).click();
    await expect(page.getByText("Why it ran over:")).toBeVisible();
    await expect(card(page, "What this job paid")).toContainText("Interruptions");

    await page.goto("/app/more/numbers");
    await settle(page);
    const over = card(page, "Why jobs ran over");
    await expect(over).toContainText("1 job of 1 ran over its quoted time");
    await expect(over.getByRole("list", { name: "Jobs that ran over" })).toContainText("50 min");
    await expect(over.getByRole("list", { name: "Why jobs ran over" })).toContainText(
      "Interruptions",
    );
    await expect(over.getByRole("list", { name: "Why jobs ran over" })).toContainText(
      "1 job, 50 min over",
    );
    await sweep(page, "your numbers, jobs over");
  });

  test("a job that did not run over is not asked why", async ({ page }) => {
    test.setTimeout(240_000);
    await freshShop(page, "onti", "On Time Demo Joinery");
    const { id: quoteId } = await sentQuote(page, "Walnut table");
    await api(page, "post", `/api/v1/quotes/${quoteId}/close`, { outcome: "approved" }, 200);
    const { job } = await api(page, "post", "/api/v1/jobs", { quoteId }, 201, {
      "Idempotency-Key": randomUUID(),
    });
    const clientId = randomUUID();
    await api(
      page,
      "post",
      `/api/v1/jobs/${job.id}/time-entries`,
      { clientId, stage: "Design", minutes: 60 },
      201,
      { "Idempotency-Key": clientId },
    );
    await api(page, "post", `/api/v1/jobs/${job.id}/status`, { status: "done" }, 200);
    await page.goto(`/app/jobs/${job.id}`);
    await settle(page);
    await page.getByRole("button", { name: "Close out this job" }).click();
    await expect(page.getByRole("button", { name: "Yes, close out this job" })).toBeVisible();
    await expect(page.getByText("Why did it run over?")).toHaveCount(0);
  });

  test("add a customer with a source, win a quote for them, and see where work comes from", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await freshShop(page, "source", "Source Demo Joinery");
    await page.goto("/app/more/customers");
    await settle(page);
    await page.getByRole("button", { name: "Add a customer" }).click();
    await page.getByLabel("Name", { exact: true }).fill("Maple Street Dental");
    const group = page.getByRole("group", { name: "Where did they come from?" });
    await expect(group.getByRole("radio")).toHaveCount(7);
    await expect(group.getByRole("radio", { checked: true })).toHaveCount(0);
    await group.getByLabel("A show or market", { exact: true }).check();
    await sweep(page, "customer form");
    await page.getByRole("button", { name: "Add this customer" }).click();
    await expect(page.getByText("Added Maple Street Dental.")).toBeVisible();

    const { customers } = await api(page, "get", "/api/v1/customers", undefined, 200);
    const customer = customers.find((c: { name: string }) => c.name === "Maple Street Dental");
    expect(customer.source).toBe("show_or_market");

    // Their page says where they came from.
    await page.goto(`/app/more/customers/${customer.id}`);
    await settle(page);
    await expect(card(page, "Where they came from")).toContainText("A show or market");

    // A quote for them, won: the numbers name the source.
    const { id } = await sentQuote(page, "Walnut table", customer.id);
    await api(page, "post", `/api/v1/quotes/${id}/close`, { outcome: "approved" }, 200);
    await page.goto("/app/more/numbers");
    await settle(page);
    const where = card(page, "Where your work comes from");
    const list = where.getByRole("list", { name: "Where your work comes from" });
    await expect(list).toContainText("A show or market");
    await expect(list).toContainText("100% won");
    await expect(list).toContainText("Won 1, lost 0. $615.20 won.");
    await sweep(page, "your numbers, sources");

    // Clearing the source from the form takes it off their page.
    await page.goto("/app/more/customers");
    await settle(page);
    await page.getByRole("button", { name: /Maple Street Dental/ }).click();
    const edit = page.getByRole("group", { name: "Where did they come from?" });
    await expect(edit.getByLabel("A show or market", { exact: true })).toBeChecked();
    await page.getByRole("button", { name: "Clear my choice" }).click();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Saved Maple Street Dental.")).toBeVisible();
    await page.goto(`/app/more/customers/${customer.id}`);
    await settle(page);
    await expect(page.getByRole("heading", { level: 2, name: "Where they came from" })).toHaveCount(
      0,
    );
  });

  test("the quote page says whether the customer opened the link", async ({ page, browser }) => {
    test.setTimeout(240_000);
    await freshShop(page, "opened", "Opened Demo Joinery");
    const { id, url } = await sentQuote(page, "Walnut table");

    await page.goto(`/app/quotes/${id}`);
    await settle(page);
    await expect(page.getByText("Not opened yet.")).toBeVisible();
    await sweep(page, "a sent quote, not opened");

    // The customer opens their link in their own browser.
    const context = await browser.newContext();
    const customer = await context.newPage();
    await customer.goto(url);
    await expect(customer.getByRole("heading", { level: 1 })).toBeVisible();
    await context.close();

    await page.goto(`/app/quotes/${id}`);
    await settle(page);
    await expect(page.getByText(/^Opened once, on [A-Z][a-z]{2} \d{1,2}, \d{4}, /)).toBeVisible();
    await sweep(page, "a sent quote, opened");
  });
});
