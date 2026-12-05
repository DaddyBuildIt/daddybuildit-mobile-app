import { expect, settle, test } from "./support";

/**
 * The outbox in a real browser: IndexedDB keeps an entry through going offline
 * and a reload, and it is sent exactly once, with its Idempotency-Key, when
 * the signal returns. The demo lives on the /kit page. The route it posts to
 * does not exist yet, so the test answers it.
 */
test("an entry saved with no signal survives a reload and is sent once when the signal returns", async ({
  page,
  context,
}) => {
  const posts: string[] = [];
  let open = false;
  await page.route("**/api/v1/kit-demo/time-entries", async (route) => {
    if (!open) {
      await route.abort("internetdisconnected");
      return;
    }
    const request = route.request();
    expect(request.headers()["content-type"]).toBe("application/json");
    posts.push(request.headers()["idempotency-key"] ?? "");
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });

  await page.goto("/kit");
  await settle(page);
  await context.setOffline(true);
  await page.getByRole("button", { name: "Save a demo entry" }).click();
  await expect(page.getByText("1 entry waiting to send")).toBeVisible();
  await expect(
    page.getByText("No signal. Your time is saved on this phone and will send by itself."),
  ).toBeVisible();

  // The reload happens with the signal back but the route still refusing, so the
  // page loads and the saved entry has to come from IndexedDB.
  await context.setOffline(false);
  await page.reload();
  await settle(page);
  await expect(page.getByText("1 entry waiting to send")).toBeVisible();

  open = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByText(/waiting to send/)).toBeHidden();
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  // Nothing is sent a second time.
  await page.reload();
  await settle(page);
  await expect(page.getByText(/waiting to send/)).toBeHidden();
  expect(posts).toHaveLength(1);
});

test("an entry the server refuses is listed with its words and can be removed", async ({
  page,
}) => {
  await page.route("**/api/v1/kit-demo/time-entries", (route) =>
    route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "invalid", message: "Pick a stage first." } }),
    }),
  );
  await page.goto("/kit");
  await settle(page);
  await page.getByRole("button", { name: "Save a demo entry" }).click();
  await expect(page.getByText("Pick a stage first.")).toBeVisible();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("Pick a stage first.")).toBeHidden();
});
