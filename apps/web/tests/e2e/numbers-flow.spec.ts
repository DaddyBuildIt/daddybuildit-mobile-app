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
 * The shop's numbers where the work happens, at phone size: the strip on Today,
 * the follow-up list on the numbers screen and a customer's history. The
 * follow-up list itself needs a quote sent more than 5 days ago, which a browser
 * cannot arrange, so the route and screen tests cover that.
 */

/** The card with this heading. */
const card = (page: Page, name: string) =>
  page.locator("section", { has: page.getByRole("heading", { level: 2, name, exact: true }) });

test.use({ viewport: { width: 390, height: 844 } });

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

async function freshShop(page: Page, label: string, withRate = true) {
  await signIn(page.request, uniqueEmail(label), { shopName: `${label} Demo Joinery` });
  if (!withRate) return;
  // $71.04 an hour: (110,000 x 12 + 5,500,000) / (48 x 40 x 50%) = 6,820,000 / 960.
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

/** Design 1 h and Milling 2 h 30 min quoted: $615.20, deposit $307.60. */
const worked = (title: string, jobTypeId: string | null, customerId: string | null) => ({
  title,
  customerId,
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

async function newKind(page: Page, name: string) {
  const { jobType } = await api(
    page,
    "post",
    "/api/v1/job-types",
    { name, stages: ["Design", "Milling", "Finish"] },
    201,
  );
  return jobType.id as string;
}

/** A quote sent through the screens. Returns its id. */
async function sentQuote(
  page: Page,
  title: string,
  jobTypeId: string | null,
  customerId: string | null = null,
): Promise<string> {
  const { quote } = await api(page, "post", "/api/v1/quotes", { title }, 201);
  await api(
    page,
    "put",
    `/api/v1/quotes/${quote.id}/draft`,
    worked(title, jobTypeId, customerId),
    200,
  );
  await page.goto(`/app/quotes/${quote.id}`);
  await page.getByRole("button", { name: "Preview and send" }).click();
  await expect(page).toHaveURL(/\/preview$/);
  await page.getByRole("button", { name: "Send and make the link" }).click();
  await expect(page.getByLabel("The link for your customer")).toHaveValue(
    new RegExp(`^${BASE_URL}/q/`),
  );
  return quote.id as string;
}

const settleQuote = (page: Page, id: string, outcome: "approved" | "declined") =>
  api(page, "post", `/api/v1/quotes/${id}/close`, { outcome }, 200);

async function startJob(page: Page, quoteId: string): Promise<string> {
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

async function closeJob(
  page: Page,
  title: string,
  kind: string,
  time: { Design: number; Milling: number },
  materialCents: number,
  customerId: string | null = null,
) {
  const quoteId = await sentQuote(page, title, kind, customerId);
  await settleQuote(page, quoteId, "approved");
  const jobId = await startJob(page, quoteId);
  await logged(page, jobId, "Design", time.Design);
  await logged(page, jobId, "Milling", time.Milling);
  await api(
    page,
    "post",
    `/api/v1/jobs/${jobId}/expenses`,
    { kind: "material", name: "Boards", amountCents: materialCents, spentOn: "2026-12-01" },
    201,
    { "Idempotency-Key": randomUUID() },
  );
  await api(page, "post", `/api/v1/jobs/${jobId}/status`, { status: "done" }, 200);
  await api(page, "post", `/api/v1/jobs/${jobId}/close-out`, {}, 201, {
    "Idempotency-Key": randomUUID(),
  });
}

test.describe("numbers where the work happens", () => {
  test("a new shop sees a calm line on Today, and a customer with nothing sees what will appear", async ({
    page,
  }) => {
    await freshShop(page, "flowempty");
    await newKind(page, "Dining table");
    const { customer } = await api(
      page,
      "post",
      "/api/v1/customers",
      { name: "Maple Street Dental" },
      201,
    );

    await page.goto("/app");
    await settle(page);
    const week = card(page, "This week");
    await expect(week).toContainText("This fills in as you go");
    await expect(week.getByRole("link", { name: "See your numbers" })).toBeVisible();
    await expectNoSidewaysScroll(page);

    await page.goto(`/app/more/customers/${customer.id}`);
    await settle(page);
    await expect(
      page.getByRole("heading", { level: 1, name: "Maple Street Dental" }),
    ).toBeVisible();
    await expect(card(page, "History")).toContainText("Nothing yet.");
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      expect(await seriousFindings(page), `${scheme} mode`).toEqual([]);
    }

    // No such person is a plain not-found page.
    const res = await page.goto("/app/more/customers/00000000-0000-4000-8000-000000000000");
    expect(res?.status()).toBe(404);
  });

  test("a busy shop sees the week on Today and each customer's history", async ({ page }) => {
    test.setTimeout(240_000);
    await freshShop(page, "flowbusy");
    const table = await newKind(page, "Dining table");
    const { customer } = await api(
      page,
      "post",
      "/api/v1/customers",
      { name: "Maple Street Dental" },
      201,
    );

    // Closed for Maple: Design 60 + Milling 195 = 255 minutes, materials $45.00:
    // (61,520 - 4,500) x 60 / 255 = $134.16 an hour. Billed $615.20.
    await closeJob(page, "Reception desk", table, { Design: 60, Milling: 195 }, 4500, customer.id);
    // Waiting for Maple, and one the customer turned down.
    const waitingId = await sentQuote(page, "Coat rack", table, customer.id);
    await settleQuote(page, await sentQuote(page, "Too dear", table, customer.id), "declined");
    // A job done but not closed out, with 90 minutes logged: 255 + 90 = 345 minutes = 5.75 hours this week.
    const doneQuote = await sentQuote(page, "Almost finished", table);
    await settleQuote(page, doneQuote, "approved");
    const doneJob = await startJob(page, doneQuote);
    await logged(page, doneJob, "Design", 90);
    await api(page, "post", `/api/v1/jobs/${doneJob}/status`, { status: "done" }, 200);

    // Today: the strip, with each figure a link to where the maker acts.
    await page.goto("/app");
    await settle(page);
    const list = card(page, "This week").getByRole("list", { name: "This week" });
    await expect(list).toContainText("5.75 hours logged");
    const waiting = list.getByRole("link", { name: /1 quote waiting for an answer/ });
    await expect(waiting).toContainText("$615.20");
    await expect(waiting).toHaveAttribute("href", "/app/quotes");
    // Nothing is older than 5 days yet, so there is no follow-up line.
    await expect(list.getByRole("link", { name: /to follow up/ })).toHaveCount(0);
    const finished = list.getByRole("link", { name: /1 job finished, waiting to be closed out/ });
    await expect(finished).toHaveAttribute("href", `/app/jobs/${doneJob}`);
    const paid = list.getByRole("link", { name: /An hour paid \$134\.16/ });
    await expect(paid).toContainText("Above your rate");
    await expect(paid).toContainText("Your shop rate is $71.04.");
    await expectNoSidewaysScroll(page);

    // Today at its busiest, light and dark.
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      expect(await seriousFindings(page), `Today, ${scheme} mode`).toEqual([]);
    }

    // The numbers screen: the follow-up list says none is late, and finished jobs have their own line.
    await page.goto("/app/more/numbers");
    await settle(page);
    const quotes = card(page, "How quotes end");
    await expect(
      quotes.getByRole("heading", { level: 3, name: "Quotes to follow up" }),
    ).toBeVisible();
    await expect(quotes).toContainText("No quote has gone more than 5 days without an answer.");
    const booked = card(page, "Work booked");
    const line = booked
      .getByRole("listitem")
      .filter({ hasText: "Finished, waiting to be closed out" });
    await expect(line).toContainText("$615.20");
    await expect(line).toContainText("Still to come on 1 finished job");
    await expectNoSidewaysScroll(page);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      expect(await seriousFindings(page), `numbers, ${scheme} mode`).toEqual([]);
    }

    // The route behind the strip says the same.
    const today = await api(page, "get", "/api/v1/numbers/today", undefined, 200);
    expect(today).toMatchObject({
      minutesLogged: 345,
      hoursLogged: 5.75,
      waiting: { count: 1, valueCents: 61520 },
      followUps: { count: 0 },
      finished: { count: 1, firstJobId: doneJob },
      hourPaid: { jobs: 1, hourPaidCents: 13416, versusShopRate: "above" },
    });

    // A customer's history, reached from the customer's sheet.
    await page.goto("/app/more/customers");
    await settle(page);
    await page.getByRole("button", { name: /Maple Street Dental/ }).click();
    await page.getByRole("link", { name: "See their history" }).click();
    await expect(page).toHaveURL(new RegExp(`/app/more/customers/${customer.id}$`));
    await expect(
      page.getByRole("heading", { level: 1, name: "Maple Street Dental" }),
    ).toBeVisible();
    const history = card(page, "History");
    const figures = history.getByRole("list", { name: "Their history in numbers" });
    await expect(figures).toContainText("Billed$615.20");
    await expect(figures).toContainText("An hour paid$134.16");
    await expect(history).toContainText("billed $615.20, and an hour paid $134.16 over 4.25 hours");
    const theirQuotes = history.getByRole("list", { name: "Their quotes" });
    await expect(theirQuotes.getByRole("listitem")).toHaveCount(3);
    await expect(theirQuotes.getByRole("link", { name: /Coat rack/ })).toHaveAttribute(
      "href",
      `/app/quotes/${waitingId}`,
    );
    await expect(theirQuotes.getByRole("link", { name: /Too dear/ })).toContainText("Said no");
    const jobs = history.getByRole("list", { name: "Their closed jobs" });
    await expect(jobs.getByRole("listitem")).toHaveCount(1);
    await expect(jobs.getByRole("link", { name: /Reception desk/ })).toContainText(
      "$615.20 billed",
    );

    // Fits a phone, at large text, and has no serious accessibility findings in light and dark.
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expectNoSidewaysScroll(page);
    }
    await doubleText(page);
    await expectNoSidewaysScroll(page);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      expect(await seriousFindings(page), `history, ${scheme} mode`).toEqual([]);
    }
  });
});
