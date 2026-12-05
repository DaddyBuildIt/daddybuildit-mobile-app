import { expect, test } from "@playwright/test";
import { ROUTES, settle, watchProblems } from "./support";

for (const route of ROUTES) {
  test(`${route.path} loads with no errors`, async ({ page }) => {
    const problems = watchProblems(page);
    const response = await page.goto(route.path);
    expect(response?.status()).toBe(200);
    await settle(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(route.heading);
    await expect(page).toHaveTitle(/Benchbook/);
    expect(problems).toEqual([]);
  });
}

test("the health route says ok", async ({ request }) => {
  const response = await request.get("/api/v1/health");
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
});

test("an unknown address shows the not-found page", async ({ page }) => {
  const response = await page.goto("/no-such-page");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "We could not find that page" })).toBeVisible();
  await page.getByRole("link", { name: "Go home" }).click();
  await expect(page).toHaveURL("/");
});

test("the landing page keeps the owner's promise and Sign in goes to /sign-in", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByText(
      "Tell me, before I say yes, what this job has to cost. Tell me, when it is done, what it really paid. Then fix my next quote.",
    ),
  ).toBeVisible();
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/sign-in");
});

test("the skip link jumps to the page", async ({ page }) => {
  await page.goto("/sign-in");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to the page" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();
});

test("the web app manifest and icons are served", async ({ request, page }) => {
  await page.goto("/");
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    "href",
    "/manifest.webmanifest",
  );
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);
  const manifest = await (await request.get("/manifest.webmanifest")).json();
  expect(manifest.name).toBe("Benchbook");
  expect(manifest.display).toBe("standalone");
  for (const icon of manifest.icons as { src: string }[]) {
    expect((await request.get(icon.src)).status(), icon.src).toBe(200);
  }
  expect((await request.get("/apple-touch-icon.png")).status()).toBe(200);
});
