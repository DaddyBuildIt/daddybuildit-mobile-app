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
 * "Jobs like this" in the quote builder, and the warning before a job runs over,
 * at phone and desktop size (the phone, phone-small and desktop projects). A browser
 * cannot make a change that has waited more than 5 days (a sent quote never changes),
 * so that nudge is proved by the engine, route and screen tests.
 */

/** The card with this heading. */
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

test.describe("jobs like this, and the warning before a job runs over", () => {
  test("the builder shows the card for a kind with a closed job, and nothing for one without", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await freshShop(page, "likethis");
    const table = await newKind(page, "Dining table");
    const gate = await newKind(page, "Garden gate");

    // One closed table: Design 60 + Milling 195 = 255 minutes, materials $45.00.
    // (61,520 - 4,500) x 60 / 255 = $134.16 an hour. Milling is 45 minutes over its 150: 30 percent.
    await closeJob(page, "Reception desk", table, { Design: 60, Milling: 195 }, 4500);

    // A new quote with no kind chosen: no card.
    const { quote } = await api(page, "post", "/api/v1/quotes", { title: "A new table" }, 201);
    await page.goto(`/app/quotes/${quote.id}`);
    await settle(page);
    await expect(page.getByRole("heading", { level: 2, name: "The job" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Jobs like this" })).toHaveCount(0);

    // A kind with no closed job: still nothing, no empty box.
    await page.getByLabel("Kind of job").selectOption({ label: "Garden gate" });
    await settle(page);
    await expect(page.getByRole("heading", { level: 2, name: "Jobs like this" })).toHaveCount(0);

    // The kind with a closed job: the card, with the figures and both links.
    await page.getByLabel("Kind of job").selectOption({ label: "Dining table" });
    const like = card(page, "Jobs like this");
    await expect(like).toBeVisible();
    await expect(like).toContainText("You have closed 1 job of this kind (Dining table).");
    await expect(like).toContainText("An hour really paid $134.16 across them");
    await expect(like).toContainText("above your shop rate of $71.04");
    await expect(like).toContainText("Milling ran over the most: 45 min over, 30% over.");
    await expect(like).toContainText("does not change anything in this quote");
    await expect(like.getByRole("link", { name: "What your jobs taught you" })).toHaveAttribute(
      "href",
      "/app/more/lessons",
    );
    await expect(like.getByRole("link", { name: "Your numbers" })).toHaveAttribute(
      "href",
      "/app/more/numbers",
    );
    // Going back to the kind with nothing takes the card away again.
    await page.getByLabel("Kind of job").selectOption({ label: "Garden gate" });
    await expect(page.getByRole("heading", { level: 2, name: "Jobs like this" })).toHaveCount(0);
    await page.getByLabel("Kind of job").selectOption({ label: "Dining table" });
    await expect(card(page, "Jobs like this")).toBeVisible();

    // The route says the same, and another kind's id with nothing closed has zero jobs.
    expect(await api(page, "get", `/api/v1/numbers/kind/${table}`, undefined, 200)).toMatchObject({
      jobs: 1,
      hourPaidCents: 13416,
      versusShopRate: "above",
      worstStage: { stage: "Milling", differenceMinutes: 45, percentOver: 30 },
    });
    expect(await api(page, "get", `/api/v1/numbers/kind/${gate}`, undefined, 200)).toMatchObject({
      jobs: 0,
    });
    await api(
      page,
      "get",
      "/api/v1/numbers/kind/00000000-0000-4000-8000-000000000000",
      undefined,
      404,
    );

    // Fits the screen, at large text, and has no serious findings in light and dark.
    await expectNoSidewaysScroll(page);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      expect(await seriousFindings(page), `builder, ${scheme} mode`).toEqual([]);
    }
    await doubleText(page);
    await expectNoSidewaysScroll(page);
    await like.scrollIntoViewIfNeeded();
    await expect(like).toBeVisible();
  });

  test("a job at 80 percent of a stage says so, on the job and on Today, and goes quiet once it is over", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await freshShop(page, "nearquote");
    const table = await newKind(page, "Dining table");
    const quoteId = await sentQuote(page, "Walnut table", table);
    await settleQuote(page, quoteId, "approved");
    const jobId = await startJob(page, quoteId);

    // Milling is quoted 2 h 30 min. 100 minutes is 66 percent: nothing to say yet.
    await logged(page, jobId, "Milling", 100);
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    const going = card(page, "How the job is going");
    await expect(going).toContainText("On track");
    await expect(going).not.toContainText("of its quoted time");
    await page.goto("/app");
    await settle(page);
    await expect(page.getByRole("link", { name: /close to (its|their) quoted time/ })).toHaveCount(
      0,
    );

    // 128 minutes is 85 percent of 150: the warning.
    await logged(page, jobId, "Milling", 28);
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    await expect(going).toContainText("Close to the quoted time");
    await expect(going).toContainText(
      "Milling is at 85% of its quoted time (2 h 8 min of 2 h 30 min).",
    );
    await expectNoSidewaysScroll(page);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      expect(await seriousFindings(page), `job, ${scheme} mode`).toEqual([]);
    }
    await doubleText(page);
    await expectNoSidewaysScroll(page);
    await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));

    // Today's strip counts it and opens the job.
    await page.goto("/app");
    await settle(page);
    const near = card(page, "This week").getByRole("link", {
      name: /1 job close to its quoted time/,
    });
    await expect(near).toHaveAttribute("href", `/app/jobs/${jobId}`);
    await expectNoSidewaysScroll(page);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      expect(await seriousFindings(page), `Today, ${scheme} mode`).toEqual([]);
    }
    expect(await api(page, "get", "/api/v1/numbers/today", undefined, 200)).toMatchObject({
      nearQuoted: { count: 1, firstJobId: jobId },
      changeFollowUps: { count: 0 },
    });

    // 151 minutes is past the quote: the existing over wording stands and the warning is gone.
    await logged(page, jobId, "Milling", 23);
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    await expect(going).toContainText("Over the quote so far: Milling.");
    await expect(going).not.toContainText("of its quoted time");
    await page.goto("/app");
    await settle(page);
    await expect(page.getByRole("link", { name: /close to (its|their) quoted time/ })).toHaveCount(
      0,
    );
  });
});
