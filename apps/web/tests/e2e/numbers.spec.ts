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
 * Your numbers, at phone size: a shop with closed jobs, quotes in each state
 * and an open job; an empty shop; and the links from More and Today.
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
async function sentQuote(page: Page, title: string, jobTypeId: string | null): Promise<string> {
  const { quote } = await api(page, "post", "/api/v1/quotes", { title }, 201);
  await api(page, "put", `/api/v1/quotes/${quote.id}/draft`, worked(title, jobTypeId), 200);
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
) {
  const quoteId = await sentQuote(page, title, kind);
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

test.describe("your numbers", () => {
  test("a shop with closed jobs, quotes in each state and an open job sees the right figures", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await freshShop(page, "numbers");
    const table = await newKind(page, "Dining table");
    const shelf = await newKind(page, "Bookshelf");

    // Table: Design 60 + Milling 195 = 255 minutes, materials $45.00: (61,520 - 4,500) x 60 / 255 = $134.16 an hour.
    await closeJob(page, "Walnut table", table, { Design: 60, Milling: 195 }, 4500);
    // Bookshelf: 1,200 minutes, materials $900.00: (61,520 - 90,000) x 60 / 1,200 = -$14.24 an hour.
    await closeJob(page, "Costly shelf", shelf, { Design: 600, Milling: 600 }, 90000);
    // Together: 28,540 x 60 / 1,455 minutes = $11.77 an hour over 24.25 hours.
    // Quoted 2 x 210 = 420 minutes: 1,455 against 420 is 246% over.

    // One quote waiting, one declined.
    await sentQuote(page, "Waiting quote", table);
    await settleQuote(page, await sentQuote(page, "Declined quote", shelf), "declined");

    // An open job: 210 quoted, 100 logged, deposit received ($307.60 of $615.20).
    const openQuote = await sentQuote(page, "Open job", table);
    await settleQuote(page, openQuote, "approved");
    const openJob = await startJob(page, openQuote);
    await logged(page, openJob, "Design", 100);
    await api(page, "post", `/api/v1/jobs/${openJob}/deposit`, { received: true }, 200);

    await page.goto("/app/more/numbers");
    await settle(page);
    await expect(page.getByRole("heading", { level: 1, name: "Your numbers" })).toBeVisible();

    // What an hour really paid.
    const hour = card(page, "What an hour really paid");
    await expect(hour).toContainText("$11.77");
    await expect(hour).toContainText("$71.04");
    await expect(hour).toContainText(
      "Over 2 closed jobs in the last 90 days you worked 24.25 hours.",
    );
    await expect(hour).toContainText("That pays less than your shop rate.");
    const kinds = hour.getByRole("list", { name: "What an hour paid by kind of work" });
    await expect(kinds.getByRole("listitem")).toHaveText([
      /Dining table.*\$134\.16 an hour \(1 job\).*Pays more than your shop rate/s,
      /Bookshelf.*-\$14\.24 an hour \(1 job\).*Pays less than your shop rate/s,
    ]);
    await expect(
      hour.getByRole("list", { name: "What an hour paid each month" }).getByRole("listitem"),
    ).toHaveCount(1);

    // Where the hours go.
    const stages = card(page, "Where the hours go");
    await expect(stages).toContainText("246% over compared with what you quoted");
    await expect(stages).toContainText("Design ran over the most");
    const stageList = stages.getByRole("list", { name: "Quoted time and real time by stage" });
    await expect(stageList).toContainText("Quoted 2 h");
    await expect(stageList).toContainText("Took 11 h");
    await expect(
      stages.getByRole("link", { name: "See what your jobs taught you" }),
    ).toHaveAttribute("href", "/app/more/lessons");

    // How quotes end: won 3 (the two closed jobs and the open job), lost 1, waiting 1.
    const quotes = card(page, "How quotes end");
    const ended = quotes.getByRole("list", { name: "How your quotes ended" });
    await expect(ended.getByRole("listitem")).toHaveText([
      /Won\s*3/,
      /Lost\s*1/,
      /Waiting\s*1/,
      /Win rate\s*75%/,
      /Days to a yes\s*the same day/,
      /Value waiting\s*\$615\.20/,
    ]);
    await expect(quotes.getByRole("link", { name: "Open your quotes" })).toHaveAttribute(
      "href",
      "/app/quotes",
    );

    // Work booked: 110 minutes left (1.83 hours), $307.60 to come.
    const booked = card(page, "Work booked");
    await expect(booked.getByRole("list", { name: "Work booked" })).toContainText("1.83 hours");
    await expect(booked).toContainText("$307.60");
    await expect(booked).toContainText("you are booked for about 0.3 weeks");

    // Shop rate check: time is only logged this week.
    const rate = card(page, "Shop rate check");
    await expect(rate).toContainText("Not enough yet.");
    await expect(rate).toContainText("you have 1");
    await expect(rate).toContainText("Only time you log on jobs in the app counts here.");
    await expect(rate.getByRole("link", { name: "Open your shop rate" })).toHaveAttribute(
      "href",
      "/app/more/shop-rate",
    );

    // The period switch keeps the same page and marks the one in use.
    const switcher = page.getByRole("navigation", { name: "Time period" });
    await expect(switcher.locator('[aria-current="page"]')).toHaveText("Last 90 days");
    await switcher.getByRole("link", { name: "All time" }).click();
    await expect(page).toHaveURL(/\/app\/more\/numbers\?period=all$/);
    await expect(switcher.locator('[aria-current="page"]')).toHaveText("All time");
    await expect(card(page, "What an hour really paid")).toContainText("Over 2 closed jobs so far");
    // Back with no number: the same API answer the screen was made from.
    const numbers = await api(page, "get", "/api/v1/numbers?period=all", undefined, 200);
    expect(numbers.closedJobs.hourPaidCents).toBe(1177);

    // Fits a phone, at large text, and has no serious accessibility findings in light and dark.
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expectNoSidewaysScroll(page);
    }
    await doubleText(page);
    await expectNoSidewaysScroll(page);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      expect(await seriousFindings(page), `${scheme} mode`).toEqual([]);
    }
  });

  test("an empty shop sees what will appear and what to do first", async ({ page }) => {
    await freshShop(page, "numbersempty", false);
    await page.goto("/app/more/numbers");
    await settle(page);
    await expect(page.getByText("Close out your first job and this fills in.")).toBeVisible();
    await expect(
      page.getByText("Log your time on a job and close it out, and this fills in."),
    ).toBeVisible();
    await expect(page.getByText("Send your first quote and this fills in.")).toBeVisible();
    await expect(page.getByText("Nothing is booked right now.")).toBeVisible();
    await expect(page.getByText("Set your shop rate first.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to your quotes" })).toHaveCount(2);
    await expectNoSidewaysScroll(page);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      expect(await seriousFindings(page), `${scheme} mode`).toEqual([]);
    }
  });

  test("the links from More and Today lead to it", async ({ page }) => {
    await freshShop(page, "numberslinks");
    await newKind(page, "Dining table");
    await page.goto("/app/more");
    await page.getByRole("link", { name: "Your numbers" }).click();
    await expect(page).toHaveURL(/\/app\/more\/numbers$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your numbers");
    await expect(page.getByRole("link", { name: "More", exact: true }).first()).toBeVisible();

    await page.goto("/app");
    await page.getByRole("link", { name: "See your numbers" }).click();
    await expect(page).toHaveURL(/\/app\/more\/numbers$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your numbers");
  });
});
