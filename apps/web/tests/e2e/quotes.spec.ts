import type { Page } from "@playwright/test";
import {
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

/** A signed-in person with a brand new shop, so a test never leans on another test's data. */
async function freshShop(page: Page, label: string) {
  await signIn(page.request, uniqueEmail(label), { shopName: `${label} Demo Shop` });
}

const send = async (
  page: Page,
  method: "post" | "put",
  path: string,
  data: unknown,
  expected: number,
) => {
  const res = await page.request[method](path, { headers: SAME_ORIGIN, data });
  expect(res.status(), `${method} ${path}`).toBe(expected);
  return res.json();
};

/** The worked example inputs: $1,100 a month, $55,000 a year, 48 weeks x 40 hours x 50% = $71.04. */
const RATE = {
  overheadLines: [{ id: "overhead", name: "Overhead", monthlyCents: 110000 }],
  payWantedYearCents: 5500000,
  weeksPerYear: 48,
  hoursPerWeek: 40,
  billablePercent: 50,
};

async function setUp(page: Page) {
  await send(page, "put", "/api/v1/shop-rate", RATE, 200);
  const { jobType } = await send(
    page,
    "post",
    "/api/v1/job-types",
    { name: "Dining table", stages: ["Design", "Milling"] },
    201,
  );
  const { customer } = await send(
    page,
    "post",
    "/api/v1/customers",
    { name: "Maple Street Dental" },
    201,
  );
  return { jobType, customer };
}

const bar = (page: Page) => page.getByRole("region", { name: "Your price" });
const status = (page: Page) => bar(page).locator(".bb-bar__status");

test.describe("quotes", () => {
  test("build the worked example, see it again after a reload, preview it, round it, and delete it", async ({
    page,
  }) => {
    await freshShop(page, "build");
    await setUp(page);
    const problems = watchProblems(page);

    await page.goto("/app/quotes");
    await settle(page);
    await expect(page.getByRole("heading", { name: "No quotes yet" })).toBeVisible();
    await page.getByRole("link", { name: "New quote" }).first().click();
    await expect(page).toHaveURL("/app/quotes/new");

    // Start it: a title, a kind of job and a customer, then straight into the builder.
    await page.getByLabel("Title").fill("Walnut dining table");
    await page.getByLabel("Kind of job").selectOption({ label: "Dining table" });
    await page.getByLabel("Customer").selectOption({ label: "Maple Street Dental" });
    await page.getByRole("button", { name: "Start this quote" }).click();
    await expect(page).toHaveURL(/\/app\/quotes\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quote");

    // The kind's stages are there at 0 minutes, and a new quote starts with the shop's defaults.
    await expect(page.getByLabel("Design hours")).toHaveValue("0");
    await expect(page.getByLabel("Milling minutes")).toHaveValue("0");
    await expect(page.getByLabel("Margin")).toHaveValue("30");
    await expect(page.getByLabel("Deposit")).toHaveValue("0");
    await expect(bar(page)).toContainText("$0.00");

    // Materials: 10 board feet of walnut at $12.00 with 10% waste is $132.00.
    await page.getByRole("button", { name: "Add a material" }).click();
    const sheet = page.getByRole("dialog", { name: "Add a material" });
    await sheet.getByRole("button", { name: "Add this material" }).click();
    await expect(sheet.getByText("Give this material a name.")).toBeVisible();
    await sheet.getByLabel("Name").fill("Walnut");
    await sheet.getByLabel("Quantity").fill("10");
    await sheet.getByLabel("Unit", { exact: true }).selectOption({ label: "board foot" });
    await sheet.getByLabel("Cost of one unit").fill("12.00");
    await sheet.getByLabel("Waste").fill("10");
    await sheet.getByRole("button", { name: "Add this material" }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByText("10 board feet at $12.00 each, 10% waste")).toBeVisible();
    await expect(page.locator(".bb-items li", { hasText: "Walnut" })).toContainText("$132.00");

    // Time: Design 1 h and Milling 2 h 30 min is $248.64.
    await page.getByLabel("Design hours").fill("1");
    await page.getByLabel("Milling hours").fill("2");
    await page.getByLabel("Milling minutes").fill("30");
    await expect(page.locator(".bb-items li", { hasText: "Milling" })).toContainText(
      "2 h 30 min, $177.60",
    );
    await expect(page.getByText("Total time: 3 h 30 min, at $71.04 an hour.")).toBeVisible();
    await page.getByLabel("Milling minutes").fill("75");
    await expect(page.getByText("Minutes go from 0 to 59.")).toBeVisible();
    await expect(status(page)).toContainText("Not saved: Check the hours and minutes.");
    await page.getByLabel("Milling minutes").fill("30");

    // An extra, the margin and the deposit.
    await page.getByRole("button", { name: "Add an extra" }).click();
    const extra = page.getByRole("dialog", { name: "Add an extra" });
    await extra.getByLabel("Name").fill("Delivery");
    await extra.getByLabel("Amount").fill("50");
    await extra.getByRole("button", { name: "Add this extra" }).click();
    await expect(page.locator(".bb-items li", { hasText: "Delivery" })).toContainText("$50.00");
    await page.getByLabel("Margin").fill("30");
    await expect(page.getByText("That is a markup of 42.86%.")).toBeVisible();
    await page.getByLabel("Deposit").fill("50");

    // What the customer sees.
    await page.getByRole("button", { name: "Add a line" }).click();
    await page.getByLabel("Line 1", { exact: true }).fill("A walnut dining table");
    await page.getByLabel("How many, line 1").fill("1");
    await page.getByLabel("Unit, line 1").fill("table");
    await page.getByRole("button", { name: "Add a line" }).click();
    await page.getByLabel("Line 2", { exact: true }).fill("Delivery and setup");
    await page.getByRole("button", { name: "Move up Delivery and setup" }).click();
    await expect(page.getByLabel("Line 1", { exact: true })).toHaveValue("Delivery and setup");
    await page.getByRole("button", { name: "Move down Delivery and setup" }).click();
    await expect(page.getByLabel("Line 1", { exact: true })).toHaveValue("A walnut dining table");

    // The numbers: cost $430.64, price $615.20, deposit $307.60.
    await expect(status(page)).toHaveText("Saved");
    await expect(bar(page)).toContainText("$615.20");
    await expect(bar(page)).toContainText("$430.64");
    await expect(bar(page)).toContainText("$184.56");
    await expect(page.getByText("That is $307.60 to start.")).toBeVisible();

    // The numbers are on the server: they are still there after a reload.
    await page.reload();
    await expect(bar(page)).toContainText("$615.20");
    await expect(bar(page)).toContainText("$430.64");
    await expect(page.getByLabel("Milling hours")).toHaveValue("2");
    await expect(page.getByLabel("Milling minutes")).toHaveValue("30");
    await expect(page.getByLabel("Line 1", { exact: true })).toHaveValue("A walnut dining table");
    await expect(page.getByLabel("Line 2", { exact: true })).toHaveValue("Delivery and setup");
    await expect(page.getByText("shop rate changed")).toHaveCount(0);
    await expect(page.getByLabel("Customer")).toHaveValue(/[0-9a-f-]{36}/);

    // Show the math.
    await page.getByRole("button", { name: "Show the math" }).click();
    const math = page.getByRole("dialog", { name: "The math" });
    await expect(math).toContainText("Price at 30% margin");
    await expect(math).toContainText("$430.64 / (1 - 0.3)");
    await math.getByRole("button", { name: "Close" }).click();
    await expect(math).toBeHidden();

    // The preview shows only what the customer should see.
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page).toHaveURL(/\/preview$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("What your customer sees");
    const paper = page.getByRole("article", { name: "The customer's quote" });
    await expect(paper).toContainText("build Demo Shop");
    await expect(paper).toContainText("Walnut dining table");
    await expect(paper).toContainText("1 table");
    await expect(paper).toContainText("A walnut dining table");
    await expect(paper).toContainText("Delivery and setup");
    await expect(paper).toContainText("$615.20");
    await expect(paper).toContainText("$307.60");
    for (const secret of [
      "$430.64",
      "$12.00",
      "Milling",
      "margin",
      "markup",
      "$184.56",
      "Walnut,",
    ]) {
      await expect(page.locator("body")).not.toContainText(secret);
    }
    // Under the preview, the send step (not used here: this draft goes on to be deleted).
    await expect(page.getByRole("heading", { name: "Send this quote" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send and make the link" })).toBeVisible();

    // Rounding up to the next $5 gives $620.00.
    await page.getByRole("link", { name: "Back to the quote" }).first().click();
    await page.getByLabel("Up to the next $5").check();
    await expect(bar(page)).toContainText("$620.00");
    await expect(status(page)).toHaveText("Saved");
    const saved = await (await page.request.get(page.url().replace(/^.*\/app/, "/api/v1"))).json();
    expect(saved.quote.version.result.priceCents).toBe(62000);
    expect(saved.quote.version.result.costCents).toBe(43064);

    // The list shows it with a status chip and its price.
    await page.goto("/app/quotes");
    const row = page.getByRole("link", { name: /Walnut dining table/ });
    await expect(row).toContainText("Draft");
    await expect(row).toContainText("$620.00");
    await expect(row).toContainText("Maple Street Dental");
    await row.click();

    // Delete the draft, with an in-page are-you-sure step.
    await page.getByRole("button", { name: "Delete this quote" }).click();
    await expect(page.getByText("Delete this quote? It is gone for good.")).toBeVisible();
    await page.getByRole("button", { name: "Keep this quote" }).click();
    await expect(page.getByText("Delete this quote? It is gone for good.")).toHaveCount(0);
    await page.getByRole("button", { name: "Delete this quote" }).click();
    await page.getByRole("button", { name: "Yes, delete this quote" }).click();
    await expect(page).toHaveURL("/app/quotes");
    await expect(page.getByRole("heading", { name: "No quotes yet" })).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("a quote needs a shop rate, and says so with a link to it", async ({ page }) => {
    await freshShop(page, "norate");
    await page.goto("/app/quotes");
    await expect(page.getByRole("heading", { name: "Set your shop rate first" })).toBeVisible();
    await expect(page.getByRole("link", { name: "New quote" })).toHaveCount(0);
    await page.getByRole("link", { name: "Set your shop rate" }).click();
    await expect(page).toHaveURL("/app/more/shop-rate");
    await page.goto("/app/quotes/new");
    await expect(page.getByRole("heading", { name: "Set your shop rate first" })).toBeVisible();
    await expect(page.getByLabel("Title")).toHaveCount(0);
  });

  test("changing the shop rate reprices the quote when you come back, and says why", async ({
    page,
  }) => {
    await freshShop(page, "reprice");
    await setUp(page);
    const { quote } = await send(page, "post", "/api/v1/quotes", { title: "Hall bench" }, 201);
    await send(
      page,
      "put",
      `/api/v1/quotes/${quote.id}/draft`,
      {
        title: "Hall bench",
        customerId: null,
        jobTypeId: null,
        materials: [],
        labour: [{ id: "l1", stage: "Milling", minutes: 120 }],
        extras: [],
        marginPercent: 30,
        finalRounding: "none",
        depositPercent: 0,
        customerLines: [],
        expectedPriceCents: 20297,
      },
      200,
    );
    await page.goto(`/app/quotes/${quote.id}`);
    await expect(bar(page)).toContainText("$202.97");

    // Change the shop rate in the More tab: helper wages of $20,000 a year make it $91.88.
    await page.goto("/app/more");
    await page.getByRole("link", { name: "Shop rate" }).click();
    await page.getByLabel("Helper wages each year").fill("20000");
    await page.getByRole("button", { name: "Save shop rate" }).click();
    await expect(page.locator(".bb-rows div", { hasText: "Your saved rate" })).toContainText(
      "$91.88 an hour",
    );

    await page.goto(`/app/quotes/${quote.id}`);
    await expect(
      page.getByText(/Your shop rate changed since you last worked on this quote/),
    ).toBeVisible();
    // 2 h at $91.88 = $183.76, over 70% = $262.51
    await expect(bar(page)).toContainText("$262.51");
    await expect(status(page)).toHaveText("Saved");
    const after = await (await page.request.get(`/api/v1/quotes/${quote.id}`)).json();
    expect(after.quote.version.result.priceCents).toBe(26251);
    expect(after.quote.version.input.shopRateCents).toBe(9188);
  });

  test("an old tab that still has the old price takes the new rate on its next save and says why", async ({
    page,
  }) => {
    await freshShop(page, "stale");
    await setUp(page);
    const { jobType } = await setUp(page);
    const { quote } = await send(
      page,
      "post",
      "/api/v1/quotes",
      { title: "Stool", jobTypeId: jobType.id },
      201,
    );
    await page.goto(`/app/quotes/${quote.id}`);
    await expect(status(page)).toHaveText("Saved");

    // The rate changes somewhere else while this tab is open.
    await send(page, "put", "/api/v1/shop-rate", { ...RATE, helperWagesYearCents: 2000000 }, 200);
    await page.getByLabel("Milling hours").fill("2");
    await expect(
      page.getByText("Your shop rate changed, so the price is now $262.51."),
    ).toBeVisible();
    await expect(bar(page)).toContainText("$262.51");
    await expect(status(page)).toHaveText("Saved");
    const after = await (await page.request.get(`/api/v1/quotes/${quote.id}`)).json();
    expect(after.quote.version.result.priceCents).toBe(26251);
  });

  test("the title is needed, and a plain reason shows when a number is not readable", async ({
    page,
  }) => {
    await freshShop(page, "reasons");
    await setUp(page);
    await page.goto("/app/quotes/new");
    await page.getByRole("button", { name: "Start this quote" }).click();
    await expect(
      page.getByText("Give this quote a title, like Walnut dining table."),
    ).toBeVisible();
    await page.getByLabel("Title").fill("Stool");
    await page.getByRole("button", { name: "Start this quote" }).click();
    await expect(page).toHaveURL(/\/app\/quotes\/[0-9a-f-]{36}$/);
    await page.getByLabel("Margin").fill("abc");
    await expect(
      page.locator(".bb-error", { hasText: "Use numbers only, like 30 or 37.5." }),
    ).toBeVisible();
    await expect(status(page)).toContainText("Not saved: Margin:");
    await page.getByLabel("Margin").fill("100");
    await expect(
      page.locator(".bb-error", { hasText: "The margin must be under 100%." }),
    ).toBeVisible();
    await page.getByLabel("Margin").fill("35");
    await expect(status(page)).toHaveText("Saved");
    await page.getByLabel("Title").fill("");
    await expect(status(page)).toContainText("Not saved: Give this quote a title.");
  });

  test("another shop's quote is a plain not-found page", async ({ page }) => {
    await freshShop(page, "owner");
    await setUp(page);
    const { quote } = await send(page, "post", "/api/v1/quotes", { title: "Mine" }, 201);
    await freshShop(page, "stranger");
    const response = await page.goto(`/app/quotes/${quote.id}`);
    expect(response?.status()).toBe(404);
    const preview = await page.goto(`/app/quotes/${quote.id}/preview`);
    expect(preview?.status()).toBe(404);
  });
});

// With real content, at every size and in both colour schemes.
const LONG_TITLE =
  "A walnut dining table with a really long name to make it wrap onto several lines";

/** A quote with a long title, a long material name, an extra and customer lines. */
async function seeded(page: Page): Promise<string> {
  const { jobType, customer } = await setUp(page);
  const { quote } = await send(
    page,
    "post",
    "/api/v1/quotes",
    { title: LONG_TITLE, jobTypeId: jobType.id, customerId: customer.id },
    201,
  );
  const body = {
    title: LONG_TITLE,
    customerId: customer.id,
    jobTypeId: jobType.id,
    materials: [
      {
        id: "m1",
        name: "Eight quarter black walnut, rough sawn and kiln dried",
        quantity: 42.5,
        unit: "board_foot",
        unitCostCents: 1400,
        wastePercent: 20,
      },
    ],
    labour: [
      { id: "l1", stage: "Design", minutes: 90 },
      { id: "l2", stage: "Milling", minutes: 300 },
    ],
    extras: [{ id: "e1", name: "Delivery", amountCents: 15000 }],
    marginPercent: 35,
    finalRounding: "five_dollars",
    depositPercent: 50,
    customerLines: [
      {
        description: "A walnut dining table, seats eight, with a hand rubbed oil finish",
        quantity: 1,
        unit: "table",
      },
      { description: "Delivery and setup" },
    ],
  };
  // Ask the server what the price is (a refused save tells us), then save at that price.
  const refused = await send(
    page,
    "put",
    `/api/v1/quotes/${quote.id}/draft`,
    { ...body, expectedPriceCents: 1 },
    409,
  );
  await send(
    page,
    "put",
    `/api/v1/quotes/${quote.id}/draft`,
    { ...body, expectedPriceCents: refused.current.priceCents },
    200,
  );
  return quote.id as string;
}

const SCREENS = [
  { name: "the list", path: () => "/app/quotes", open: undefined },
  { name: "a new quote", path: () => "/app/quotes/new", open: undefined },
  { name: "the builder", path: (id: string) => `/app/quotes/${id}`, open: undefined },
  {
    name: "the builder with a material open",
    path: (id: string) => `/app/quotes/${id}`,
    open: /^Edit Eight quarter/,
  },
  {
    name: "the builder with the math open",
    path: (id: string) => `/app/quotes/${id}`,
    open: /^Show the math$/,
  },
  { name: "the preview", path: (id: string) => `/app/quotes/${id}/preview`, open: undefined },
] as const;

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode, with content`, () => {
    test.use({ colorScheme: scheme });
    for (const screen of SCREENS) {
      test(`${screen.name} has no serious findings`, async ({ page }) => {
        await freshShop(page, "a11yq");
        const id = await seeded(page);
        await page.goto(screen.path(id));
        await settle(page);
        if (screen.open) await page.getByRole("button", { name: screen.open }).first().click();
        expect(await seriousFindings(page)).toEqual([]);
      });
    }
  });
}

test.describe("320px wide and twice the text size, with content", () => {
  test.use({ viewport: { width: 320, height: 568 } });
  for (const screen of SCREENS) {
    test(`${screen.name} fits`, async ({ page }) => {
      await freshShop(page, "fitq");
      const id = await seeded(page);
      await page.goto(screen.path(id));
      await settle(page);
      if (screen.open) await page.getByRole("button", { name: screen.open }).first().click();
      await expectNoSidewaysScroll(page);
      await doubleText(page);
      await expectNoSidewaysScroll(page);
      await expectNotCutOff(
        page,
        ".bb-header, .bb-btn, .bb-linklist__row, .bb-items li, .bb-reorder__row, .bb-sheet, .bb-paper, .bb-bar",
      );
    });
  }
});
