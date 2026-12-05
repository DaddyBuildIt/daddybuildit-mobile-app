import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import {
  BASE_URL,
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
 * The Plan screen and the free plan's limit. The server in these tests has
 * the limit off; a browser turns it on for itself with a test-only cookie
 * (`bb_test_plan=enforce.<free jobs>`), which the server honours only in this
 * test setup. A subscribed shop needs a row only the table's owner can write,
 * so that state is covered by the route tests and the screen's unit tests.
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

async function draft(page: Page, title: string): Promise<string> {
  const { quote } = await api(page, "post", "/api/v1/quotes", { title }, 201);
  await api(page, "put", `/api/v1/quotes/${quote.id}/draft`, worked(title), 200);
  return quote.id as string;
}

/** A quote sent through the screens, then marked approved (the customer said yes in person). */
async function approvedQuote(page: Page, title: string): Promise<string> {
  const id = await draft(page, title);
  await page.goto(`/app/quotes/${id}/preview`);
  await page.getByRole("button", { name: "Send and make the link" }).click();
  await expect(page.getByLabel("The link for your customer")).toHaveValue(
    new RegExp(`^${BASE_URL}/q/`),
  );
  await api(page, "post", `/api/v1/quotes/${id}/close`, { outcome: "approved" }, 200);
  return id;
}

async function closedJob(page: Page, quoteId: string) {
  const { job } = await api(page, "post", "/api/v1/jobs", { quoteId }, 201, {
    "Idempotency-Key": randomUUID(),
  });
  await api(page, "post", `/api/v1/jobs/${job.id}/status`, { status: "done" }, 200);
  await api(page, "post", `/api/v1/jobs/${job.id}/close-out`, {}, 201, {
    "Idempotency-Key": randomUUID(),
  });
}

/** This browser only: turn the limit on with this many free jobs. */
const enforce = (page: Page, freeJobs: number) =>
  page
    .context()
    .addCookies([{ name: "bb_test_plan", value: `enforce.${freeJobs}`, url: BASE_URL }]);

const noProblems = async (page: Page) => {
  await settle(page);
  await expectNoSidewaysScroll(page);
  await expectNotCutOff(page, ".bb-card, .bb-notice, .bb-plan-bar");
  expect(await seriousFindings(page)).toEqual([]);
};

for (const scheme of ["light", "dark"] as const) {
  test.describe(`the Plan screen, ${scheme} mode`, () => {
    test.use({ colorScheme: scheme });

    test("with the limit off, it says the app is free for now", async ({ page }) => {
      await freshShop(page, `planfree${scheme}`);
      await page.goto("/app/more");
      await page.getByRole("link", { name: "Plan", exact: true }).click();
      await expect(page).toHaveURL(/\/app\/more\/plan$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Plan");
      await expect(page.getByText("0 of 3 free jobs closed")).toBeVisible();
      await expect(page.getByRole("progressbar", { name: "Free jobs closed" })).toHaveAttribute(
        "aria-valuenow",
        "0",
      );
      await expect(page.getByText(/free for now/i)).toBeVisible();
      await expect(page.getByText("$39.00 a month")).toBeVisible();
      await expect(page.getByText(/Paying is not open yet/)).toBeVisible();
      await expect(page.getByRole("button")).toHaveCount(0);
      await noProblems(page);
      const plan = await api(page, "get", "/api/v1/plan", undefined, 200);
      expect(plan.plan).toEqual({
        state: "free",
        closedJobs: 0,
        freeLimit: 3,
        priceCents: 3900,
        enforced: false,
      });
    });

    test("with the limit on and jobs to spare, it counts the free jobs", async ({ page }) => {
      await freshShop(page, `planbelow${scheme}`);
      await enforce(page, 3);
      await page.goto("/app/more/plan");
      await expect(page.getByText("0 of 3 free jobs closed")).toBeVisible();
      await expect(page.getByText(/free for now/i)).toHaveCount(0);
      await expect(page.getByText(/The first 3 jobs you close out are free/)).toBeVisible();
      await expect(page.getByText(/You could not/)).toHaveCount(0);
      await noProblems(page);
    });
  });
}

test.describe("a refused action", () => {
  test("starting a job and sending a quote both send the maker to the Plan screen", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await freshShop(page, "planlimit");
    // Made ready while the limit is off: one job to close, an approved quote, a draft to send.
    const first = await approvedQuote(page, "First walnut table");
    const second = await approvedQuote(page, "Second walnut table");
    const toSend = await draft(page, "Third walnut table");
    await closedJob(page, first);

    await enforce(page, 1);
    await page.goto("/app/more/plan");
    await expect(page.getByText("1 of 1 free job closed")).toBeVisible();
    await expect(
      page.getByText(/Starting new jobs and sending new quotes now needs/),
    ).toBeVisible();
    await expect(page.getByText(/You could not/)).toHaveCount(0);
    await noProblems(page);
    const plan = await api(page, "get", "/api/v1/plan", undefined, 200);
    expect(plan.plan).toMatchObject({ state: "limit_reached", closedJobs: 1, freeLimit: 1 });

    // The API says so in one plain message with one code.
    const refused = await page.request.post("/api/v1/jobs", {
      headers: { ...SAME_ORIGIN, "Idempotency-Key": randomUUID() },
      data: { quoteId: second },
    });
    expect(refused.status()).toBe(402);
    expect((await refused.json()).error.code).toBe("plan_limit_reached");

    // Starting a job from the Jobs tab lands on the Plan screen, which says what was refused.
    await page.goto("/app/jobs");
    await page.getByRole("button", { name: "Start the job" }).first().click();
    await expect(page).toHaveURL(/\/app\/more\/plan\?refused=start_job$/);
    await expect(page.getByText("You could not start a new job")).toBeVisible();
    await noProblems(page);

    // Sending a quote does the same.
    await page.goto(`/app/quotes/${toSend}/preview`);
    await page.getByRole("button", { name: "Send and make the link" }).click();
    await expect(page).toHaveURL(/\/app\/more\/plan\?refused=send_quote$/);
    await expect(page.getByText("You could not send a quote")).toBeVisible();
    await noProblems(page);

    // Everything to read is still there.
    await page.goto("/app/jobs");
    await expect(page.getByRole("heading", { name: "Closed", exact: true })).toBeVisible();
    await page.goto("/app/quotes");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quotes");
  });
});
