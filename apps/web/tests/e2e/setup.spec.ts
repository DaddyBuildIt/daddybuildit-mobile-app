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
} from "./support";

/** A signed-in person with a brand new shop, so a test never leans on another test's data. */
async function freshShop(page: Page, label: string) {
  await signIn(page.request, uniqueEmail(label), { shopName: `${label} Demo Shop` });
}

const post = (page: Page, path: string, data: unknown, method: "post" | "put" = "post") =>
  page.request[method](path, { headers: SAME_ORIGIN, data });

async function fillRate(page: Page) {
  await page.getByLabel("Overhead each month").fill("1,100");
  await page.getByLabel("Pay you want each year").fill("$55000");
  await page.getByLabel("Weeks you work each year").fill("48");
  await page.getByLabel("Hours you work each week").fill("40");
  await page.getByLabel("Percent of those hours you can bill").fill("50");
}

const rateStatus = (page: Page) =>
  page.getByRole("status").filter({ hasText: "An hour of your shop" });

test.describe("shop rate", () => {
  test("setting it to $71.04 shows on Today, and Get set up goes away when both are done", async ({
    page,
  }) => {
    await freshShop(page, "rate");
    await page.goto("/app");
    await expect(page.getByRole("heading", { name: "Get set up" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Set your shop rate/ })).not.toContainText("Done");
    await expect(page.getByRole("link", { name: "Make your first quote" })).toHaveCount(0);

    await page.getByRole("link", { name: /Set your shop rate/ }).click();
    await expect(page).toHaveURL("/app/more/shop-rate");
    await expect(rateStatus(page)).toContainText("Fill in the boxes below");

    await fillRate(page);
    await expect(rateStatus(page)).toContainText("$71.04");
    await expect(page.locator(".bb-rows div", { hasText: "Overhead each hour" })).toContainText(
      "$13.75",
    );
    await expect(page.locator(".bb-rows div", { hasText: "Your pay each hour" })).toContainText(
      "$57.29",
    );
    await page.getByText("Show the math").click();
    await expect(page.locator(".bb-working")).toContainText(
      "($13,200.00 overhead + $55,000.00 pay) / 960 hours",
    );

    await page.getByRole("button", { name: "Save shop rate" }).click();
    await expect(page.locator(".bb-rows div", { hasText: "Your saved rate" })).toContainText(
      "$71.04 an hour",
    );
    await expect(page.getByText("Saved. Your shop rate is up to date.")).toBeVisible();

    // The number is on the server: it is still there after a reload.
    await page.reload();
    await expect(page.getByLabel("Overhead each month")).toHaveValue("1,100.00");
    await expect(page.getByLabel("Pay you want each year")).toHaveValue("55,000.00");
    await expect(rateStatus(page)).toContainText("$71.04");

    // One step done, one to go.
    await page.goto("/app");
    await expect(page.getByRole("link", { name: /Set your shop rate/ })).toContainText("Done");
    await expect(page.getByRole("link", { name: /Add a kind of job/ })).not.toContainText("Done");
    await page.reload();
    await expect(page.getByRole("heading", { name: "Get set up" })).toBeVisible();

    await page.getByRole("link", { name: /Add a kind of job/ }).click();
    await page.getByRole("button", { name: "Bookshelf" }).click();
    await expect(page.getByRole("heading", { name: "Bookshelf" })).toBeVisible();

    await page.goto("/app");
    await page.reload();
    await expect(page.getByRole("heading", { name: "Get set up" })).toHaveCount(0);
    await expect(page.locator(".bb-big__value")).toHaveText("$71.04");
    await page.getByRole("link", { name: "Make your first quote" }).click();
    await expect(page).toHaveURL("/app/quotes");
  });

  test("takes money the way a person types it and says what is wrong in plain words", async ({
    page,
  }) => {
    await freshShop(page, "money");
    await page.goto("/app/more/shop-rate");
    await settle(page);
    await fillRate(page);
    await page.getByLabel("Overhead each month").fill("$1100.50");
    await expect(rateStatus(page)).toContainText("$71.");
    await page.getByLabel("Overhead each month").fill("lots");
    await expect(page.getByText("Use numbers only, like 1,100 or $1100.50.")).toBeVisible();
    await expect(rateStatus(page)).toContainText("Fill in the boxes below");
    await page.getByLabel("Overhead each month").fill("1,23");
    await expect(page.getByText("Use numbers only")).toBeVisible();
    await page.getByLabel("Overhead each month").fill("10.005");
    await expect(page.getByText("Use at most 2 decimal places, like 1,100.50.")).toBeVisible();
    await page.getByLabel("Overhead each month").fill("-5");
    await expect(page.getByText("This cannot be below zero.")).toBeVisible();
    await page.getByLabel("Overhead each month").fill("1100");
    await page.getByLabel("Weeks you work each year").fill("60");
    await expect(page.getByText("This can be at most 52 weeks.")).toBeVisible();
    await page.getByLabel("Weeks you work each year").fill("0");
    await expect(page.getByText(/You need some billable hours/)).toBeVisible();
    await page.getByRole("button", { name: "Save shop rate" }).click();
    await expect(page.getByText("Your saved rate")).toHaveCount(0);
  });

  test("a second save replaces the first, and helpers add to the rate", async ({ page }) => {
    await freshShop(page, "again");
    await page.goto("/app/more/shop-rate");
    await settle(page);
    await fillRate(page);
    await page.getByRole("button", { name: "Save shop rate" }).click();
    await expect(page.locator(".bb-rows div", { hasText: "Your saved rate" })).toContainText(
      "$71.04 an hour",
    );
    await page.getByLabel("Helper wages each year").fill("20000");
    await expect(page.locator(".bb-rows div", { hasText: "Helper wages each hour" })).toContainText(
      "$20.83",
    );
    await page.getByRole("button", { name: "Save shop rate" }).click();
    await expect(page.locator(".bb-rows div", { hasText: "Your saved rate" })).toContainText(
      "$91.88 an hour",
    );
    const res = await page.request.get("/api/v1/shop-rate");
    expect((await res.json()).shopRate.version).toBe(2);
  });
});

test.describe("kinds of job", () => {
  test("add one, reorder its stages, archive it and bring it back", async ({ page }) => {
    await freshShop(page, "kinds");
    await page.goto("/app/more/kinds");
    await settle(page);
    await expect(page.getByRole("heading", { name: "No kinds of job yet" })).toBeVisible();
    await page.getByRole("button", { name: "Start your own" }).click();

    const dialog = page.getByRole("dialog", { name: "Add a kind of job" });
    await dialog.getByLabel("Name").fill("Dining table");
    for (const [i, stage] of [
      "Design",
      "Milling",
      "Joinery",
      "Sanding",
      "Finish",
      "Install",
    ].entries()) {
      await expect(dialog.getByLabel(`Stage ${i + 1}`)).toHaveValue(stage);
    }
    await dialog.getByRole("button", { name: "Move up Milling" }).click();
    await expect(dialog.getByLabel("Stage 1")).toHaveValue("Milling");
    await expect(dialog.getByLabel("Stage 2")).toHaveValue("Design");
    await dialog.getByRole("button", { name: "Remove Sanding" }).click();
    await dialog.getByRole("button", { name: "Add a stage" }).click();
    await expect(dialog.getByLabel("Stage 6")).toBeFocused();
    await dialog.getByLabel("Stage 6").fill("milling");
    await dialog.getByRole("button", { name: "Add this kind of job" }).click();
    await expect(dialog.getByText("You already have a stage called that.")).toBeVisible();
    await dialog.getByLabel("Stage 6").fill("Delivery");
    await dialog.getByRole("button", { name: "Add this kind of job" }).click();

    await expect(dialog).toBeHidden();
    await expect(page.getByRole("heading", { name: "Dining table" })).toBeVisible();
    await expect(
      page.getByText("6 stages: Milling, Design, Joinery, Finish, Install, Delivery"),
    ).toBeVisible();

    // The order is kept after a reload.
    await page.reload();
    await expect(
      page.getByText("6 stages: Milling, Design, Joinery, Finish, Install, Delivery"),
    ).toBeVisible();

    // Edit: rename and move a stage down.
    await page.getByRole("button", { name: "Edit Dining table" }).click();
    const edit = page.getByRole("dialog", { name: "Edit this kind of job" });
    await edit.getByLabel("Name").fill("Dining tables");
    await edit.getByRole("button", { name: "Move down Milling" }).click();
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(edit).toBeHidden();
    await expect(page.getByRole("heading", { name: "Dining tables" })).toBeVisible();
    await expect(
      page.getByText("6 stages: Design, Milling, Joinery, Finish, Install, Delivery"),
    ).toBeVisible();

    // Archive, then bring back.
    await page.getByRole("button", { name: "Archive Dining tables" }).click();
    await expect(page.getByRole("heading", { name: "Dining tables" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Archived" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Bring back Dining tables" })).toBeVisible();
    await page.getByRole("button", { name: "Bring back Dining tables" }).click();
    await expect(page.getByRole("heading", { name: "Dining tables" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Archived" })).toHaveCount(0);
  });

  test("an empty list offers a few common kinds, one tap each", async ({ page }) => {
    await freshShop(page, "starters");
    await page.goto("/app/more/kinds");
    await settle(page);
    for (const name of ["Dining table", "Cutting board", "Built-in cabinet", "Bookshelf"]) {
      await expect(page.getByRole("button", { name })).toBeVisible();
    }
    await page.getByRole("button", { name: "Cutting board" }).click();
    await expect(page.getByRole("heading", { name: "Cutting board" })).toBeVisible();
    await expect(page.getByText("4 stages: Milling, Glue up, Sanding, Finish")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Start from one of these" })).toHaveCount(0);
  });
});

test.describe("customers", () => {
  test("add, find, edit and delete a customer", async ({ page }) => {
    await freshShop(page, "people");
    await page.goto("/app/more/customers");
    await settle(page);
    await expect(page.getByRole("heading", { name: "No customers yet" })).toBeVisible();

    const add = async (name: string, email?: string) => {
      await page.getByRole("button", { name: "Add a customer" }).click();
      const dialog = page.getByRole("dialog", { name: "Add a customer" });
      await dialog.getByLabel("Name").fill(name);
      if (email) await dialog.getByLabel("Email").fill(email);
      await dialog.getByRole("button", { name: "Add this customer" }).click();
      return dialog;
    };

    const bad = await add("Maple Street Dental", "nope");
    await expect(bad.getByText("That does not look like an email address.")).toBeVisible();
    await bad.getByLabel("Email").fill("front.desk@example.com");
    await bad.getByLabel("Phone").fill("555-0100");
    await bad.getByLabel("Note").fill("Likes oak");
    await bad.getByRole("button", { name: "Add this customer" }).click();
    await expect(bad).toBeHidden();
    await add("Cedar Hollow Farm");
    await expect(page.getByRole("button", { name: /Cedar Hollow Farm/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Maple Street Dental/ })).toContainText(
      "front.desk@example.com",
    );

    // Find
    await page.getByLabel("Find a customer").fill("cedar");
    await expect(page.getByRole("button", { name: /Maple Street Dental/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Cedar Hollow Farm/ })).toBeVisible();
    await page.getByLabel("Find a customer").fill("zzz");
    await expect(page.getByRole("heading", { name: "No one by that name" })).toBeVisible();
    await page.getByLabel("Find a customer").fill("");
    await expect(page.getByRole("button", { name: /Maple Street Dental/ })).toBeVisible();

    // Edit
    await page.getByRole("button", { name: /Maple Street Dental/ }).click();
    const edit = page.getByRole("dialog", { name: "Edit customer" });
    await expect(edit.getByLabel("Note")).toHaveValue("Likes oak");
    await edit.getByLabel("Name").fill("Maple Street Dentistry");
    await edit.getByLabel("Email").fill("");
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(edit).toBeHidden();
    await expect(page.getByRole("button", { name: /Maple Street Dentistry/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Maple Street Dentistry/ })).not.toContainText(
      "example.com",
    );

    // Delete, with an in-page are-you-sure step.
    await page.getByRole("button", { name: /Maple Street Dentistry/ }).click();
    const del = page.getByRole("dialog", { name: "Edit customer" });
    await del.getByRole("button", { name: "Delete this customer" }).click();
    await expect(del.getByText("Delete Maple Street Dentistry?")).toBeVisible();
    await del.getByRole("button", { name: "Keep this customer" }).click();
    await expect(del.getByText("Delete Maple Street Dentistry?")).toHaveCount(0);
    await del.getByRole("button", { name: "Delete this customer" }).click();
    await del.getByRole("button", { name: "Yes, delete" }).click();
    await expect(del).toBeHidden();
    await expect(page.getByRole("button", { name: /Maple Street Dentistry/ })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("button", { name: /Cedar Hollow Farm/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Maple/ })).toHaveCount(0);
  });
});

test.describe("the More tab", () => {
  test("links to the three set-up screens and keeps the email, shop and Sign out", async ({
    page,
  }) => {
    await freshShop(page, "more");
    await page.goto("/app/more");
    for (const [name, path] of [
      ["Shop rate", "/app/more/shop-rate"],
      ["Kinds of job", "/app/more/kinds"],
      ["Customers", "/app/more/customers"],
    ] as const) {
      await expect(page.getByRole("link", { name })).toHaveAttribute("href", path);
    }
    await expect(page.getByText("more Demo Shop")).toBeVisible();
    await expect(page.getByText("@example.com")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await page.getByRole("link", { name: "Kinds of job" }).click();
    // Wait for the new page, then find its own way back (the tab bar's "More" link is outside main).
    await expect(page).toHaveURL(/\/app\/more\/kinds$/);
    await expect(page.getByRole("heading", { level: 1, name: "Kinds of job" })).toBeVisible();
    await expect(page.getByRole("main").getByRole("link", { name: "More" })).toHaveAttribute(
      "href",
      "/app/more",
    );
  });
});

// With real content and an editor open, at every size and in both colour schemes.
async function seed(page: Page) {
  expect((await post(page, "/api/v1/shop-rate", rate, "put")).status()).toBe(200);
  expect(
    (
      await post(page, "/api/v1/job-types", {
        name: "A built-in cabinet with a really long name to make it wrap",
        stages: ["Design", "Milling", "Joinery", "Sanding", "Finish", "Install"],
      })
    ).status(),
  ).toBe(201);
  expect(
    (await post(page, "/api/v1/job-types", { name: "Old kind", stages: ["Milling"] })).status(),
  ).toBe(201);
  expect(
    (
      await post(page, "/api/v1/customers", {
        name: "Maple Street Dental",
        email: "front.desk.with.a.very.long.address@example.com",
        note: "Likes oak",
      })
    ).status(),
  ).toBe(201);
}

const rate = {
  overheadLines: [{ id: "overhead", name: "Overhead", monthlyCents: 110000 }],
  payWantedYearCents: 5500000,
  helperWagesYearCents: 2000000,
  weeksPerYear: 48,
  hoursPerWeek: 40,
  billablePercent: 50,
};

const SCREENS = [
  { path: "/app", open: undefined },
  { path: "/app/more/shop-rate", open: undefined },
  { path: "/app/more/kinds", open: "Add a kind of job" },
  { path: "/app/more/kinds", open: "Edit" },
  { path: "/app/more/customers", open: "Add a customer" },
  { path: "/app/more/customers", open: "Maple Street Dental" },
] as const;

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode, with content`, () => {
    test.use({ colorScheme: scheme });
    for (const screen of SCREENS) {
      test(`${screen.path} ${screen.open ? `with "${screen.open}" open ` : ""}has no serious findings`, async ({
        page,
      }) => {
        await freshShop(page, "a11y");
        await seed(page);
        await page.goto(screen.path);
        await settle(page);
        if (screen.open)
          await page
            .getByRole("button", { name: new RegExp(screen.open) })
            .first()
            .click();
        expect(await seriousFindings(page)).toEqual([]);
      });
    }
  });
}

test.describe("320px wide and twice the text size, with content", () => {
  test.use({ viewport: { width: 320, height: 568 } });
  for (const screen of SCREENS) {
    test(`${screen.path} ${screen.open ? `with "${screen.open}" open ` : ""}fits`, async ({
      page,
    }) => {
      await freshShop(page, "fit");
      await seed(page);
      await page.goto(screen.path);
      await settle(page);
      if (screen.open)
        await page
          .getByRole("button", { name: new RegExp(screen.open) })
          .first()
          .click();
      await expectNoSidewaysScroll(page);
      await doubleText(page);
      await expectNoSidewaysScroll(page);
      await expectNotCutOff(
        page,
        ".bb-header, .bb-btn, .bb-checklist__row, .bb-picklist__row, .bb-reorder__row, .bb-sheet",
      );
    });
  }
});
