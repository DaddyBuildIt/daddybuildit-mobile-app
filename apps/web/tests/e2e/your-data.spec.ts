import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, SAME_ORIGIN, signIn, test, uniqueEmail } from "./support";

/** A signed-in person with a brand new shop, so these destructive tests never touch another test's data. */
async function freshShop(page: Page, label: string, shopName: string) {
  const email = uniqueEmail(label);
  await signIn(page.request, email, { shopName });
  return email;
}

async function addCustomer(page: Page, name: string) {
  const res = await page.request.post("/api/v1/customers", {
    headers: SAME_ORIGIN,
    data: { name },
  });
  expect(res.status()).toBe(201);
}

test.describe("your data", () => {
  test("Export everything saves a file with the shop's name and the customers just added", async ({
    page,
  }) => {
    await freshShop(page, "export", "Export Demo Shop");
    await addCustomer(page, "Casey Sample");
    await addCustomer(page, "Morgan Example");

    await page.goto("/app/more");
    await page.getByRole("link", { name: "Export or delete your data" }).click();
    await expect(page).toHaveURL("/app/more/your-data");
    await expect(page.getByText("You have not exported yet.")).toBeVisible();

    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export everything" }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^benchbook-export-\d{4}-\d{2}-\d{2}\.json$/);

    const doc = JSON.parse(readFileSync((await download.path())!, "utf8"));
    expect(doc.shopName).toBe("Export Demo Shop");
    expect(doc.howToRead.length).toBeGreaterThan(2);
    const names = doc.tables.customers.map((c: { name: string }) => c.name).sort();
    expect(names).toEqual(["Casey Sample", "Morgan Example"]);
    expect(Object.keys(doc.tables)).not.toContain("sessions");

    await expect(page.getByText(/^Saved benchbook-export-/)).toBeVisible();
    await expect(page.getByText(/^Last export: /)).toBeVisible();
    await expect(page.getByText("You have not exported yet.")).toHaveCount(0);
  });

  test("deleting the shop: a wrong name is refused, the right name deletes and signs out", async ({
    page,
  }) => {
    const email = await freshShop(page, "delete", "Delete Demo Shop");
    await addCustomer(page, "Casey Sample");

    await page.goto("/app/more/your-data");
    await page.getByRole("link", { name: "Delete my shop and account" }).click();
    await expect(page).toHaveURL("/app/more/your-data/delete");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Delete your shop");
    await expect(page.getByText("This cannot be undone.")).toBeVisible();
    // The export is offered first, on the same screen.
    await expect(page.getByRole("button", { name: "Export everything" })).toBeVisible();

    const name = page.getByLabel("Type your shop's name to confirm");
    const submit = page.getByRole("button", { name: "Delete my shop and account" });

    await submit.click();
    await expect(page.getByText("Type the name of your shop to confirm.")).toBeVisible();

    await name.fill("Some Other Shop");
    await submit.click();
    await expect(
      page.getByText("That is not the shop's name, so nothing was deleted."),
    ).toBeVisible();
    await expect(page).toHaveURL("/app/more/your-data/delete");
    // Nothing happened: the shop is still there.
    expect((await page.request.get("/api/v1/customers")).status()).toBe(200);

    await name.fill("Delete Demo Shop");
    await submit.click();
    await expect(page).toHaveURL("/goodbye");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your shop is deleted");

    // Signed out, and the old shop is gone for good.
    await page.goto("/app");
    await expect(page).toHaveURL(/\/sign-in/);
    expect((await page.request.get("/api/v1/customers")).status()).toBe(401);

    // The same email starts again with no shop.
    await signIn(page.request, email);
    await page.goto("/app");
    await expect(page).toHaveURL(/\/welcome/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Set up your shop");
  });
});

test.describe("activity", () => {
  test("lists what was done, newest first, with Show more", async ({ page }) => {
    await freshShop(page, "activity", "Activity Demo Shop");
    for (let i = 1; i <= 24; i++) await addCustomer(page, `Customer ${String(i).padStart(2, "0")}`);

    await page.goto("/app/more");
    await page.getByRole("link", { name: "Activity" }).click();
    await expect(page).toHaveURL("/app/more/activity");
    const items = page.getByRole("list", { name: "Activity" }).getByRole("listitem");
    await expect(items.first()).toContainText("You added a customer");
    await expect(items).toHaveCount(20);

    await page.getByRole("button", { name: "Show more" }).click();
    // The 24 customers, and the shop and its owner joining it.
    await expect.poll(() => items.count()).toBeGreaterThan(24);
    await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0);
    await expect(page.getByText("That is everything.")).toBeVisible();
  });
});
