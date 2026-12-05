import type { Page } from "@playwright/test";
import { expect, settle, signIn, test, uniqueEmail } from "./support";
import { keptFiles, phoneReady, waitForJobsOnPhone } from "./timer-support";

/**
 * Signing out while time entries are still waiting on the phone. The entry
 * cannot be sent because the test refuses the time-entry call (the signal is
 * there for everything else), so it stays waiting. Made-up people and jobs only.
 */

const WAITING_TEXT = "1 time entry is saved on this phone and has not been sent yet.";

/** What IndexedDB holds: the number of outbox entries, timers and profile rows. */
async function phoneHolds(page: Page) {
  return page.evaluate(
    () =>
      new Promise<{ outbox: number; timers: number; profile: number }>((resolve) => {
        const open = indexedDB.open("benchbook-offline");
        open.onerror = () => resolve({ outbox: -1, timers: -1, profile: -1 });
        open.onsuccess = () => {
          const db = open.result;
          const names = ["outbox", "timers", "profile"] as const;
          const out = { outbox: 0, timers: 0, profile: 0 };
          const present = names.filter((n) => db.objectStoreNames.contains(n));
          if (present.length === 0) {
            db.close();
            resolve(out);
            return;
          }
          const tx = db.transaction(present, "readonly");
          for (const n of present) {
            tx.objectStore(n).count().onsuccess = (e) => {
              out[n] = (e.target as IDBRequest<number>).result;
            };
          }
          tx.oncomplete = () => {
            db.close();
            resolve(out);
          };
        };
      }),
  );
}

/** A signed-in phone with one entry waiting that the server has not been given. */
async function withUnsentEntry(page: Page, context: import("@playwright/test").BrowserContext) {
  const state = { open: false, posts: [] as string[] };
  await context.route("**/api/v1/jobs/*/time-entries", async (route) => {
    if (route.request().method() !== "POST" || !state.open) {
      await (route.request().method() === "POST"
        ? route.abort("connectionfailed")
        : route.fallback());
      return;
    }
    state.posts.push(route.request().headers()["idempotency-key"] ?? "");
    await route.fallback();
  });
  const ready = await phoneReady(page, "unsent", "Unsent Entry Table");
  await page.goto("/timer");
  await expect(page.getByLabel("Job")).toBeVisible();
  await page.getByLabel("Minutes").fill("20");
  await page.getByRole("button", { name: "Add this time" }).click();
  await expect(page.getByText("1 entry waiting to send")).toBeVisible();
  return { ...ready, state };
}

test.describe("signing out with time that has not been sent", () => {
  test("says so and offers two choices; staying signed in sends it when the signal is back", async ({
    page,
    context,
  }) => {
    const { state } = await withUnsentEntry(page, context);
    await page.goto("/app/more");
    await settle(page);
    await page.getByRole("button", { name: "Sign out" }).click();

    await expect(page.getByText(WAITING_TEXT)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Stay signed in/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Sign out and delete/ })).toBeVisible();
    await expect(page).toHaveURL(/\/app\/more$/);
    expect(await phoneHolds(page)).toMatchObject({ outbox: 1, profile: 1 });

    state.open = true;
    await page.getByRole("button", { name: /^Stay signed in/ }).click();
    await expect.poll(() => state.posts.length).toBe(1);
    // Still signed in, and now an ordinary sign-out has nothing to ask.
    await page.goto("/app/more");
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect.poll(async () => (await phoneHolds(page)).outbox).toBe(0);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in/);
  });

  test("signing out and deleting clears the entries, the jobs, the profile and the kept copies, and the next person sees none of it", async ({
    page,
    context,
  }) => {
    const { title, state } = await withUnsentEntry(page, context);
    await page.goto("/app/more");
    await settle(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByText(WAITING_TEXT)).toBeVisible();
    await page.getByRole("button", { name: /^Sign out and delete/ }).click();
    await expect(page).toHaveURL(/\/sign-in/);

    expect(await phoneHolds(page)).toEqual({ outbox: 0, timers: 0, profile: 0 });
    await expect
      .poll(async () =>
        Object.keys(await keptFiles(page)).filter((n) => n.startsWith("benchbook-timer-")),
      )
      .toEqual([]);
    // The entry was never sent for the first person.
    expect(state.posts).toEqual([]);

    // Another person signs in on this same phone, with the signal fully back.
    state.open = true;
    await context.clearCookies();
    await signIn(page.request, uniqueEmail("next"), { shopName: "Next Demo Joinery" });
    await page.goto("/app");
    await waitForJobsOnPhone(page, 0);
    await page.goto("/timer");
    await expect(page.getByText("No jobs to time yet")).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);
    await expect(page.getByText(/waiting to send/)).toHaveCount(0);
    expect(await phoneHolds(page)).toMatchObject({ outbox: 0, timers: 0, profile: 1 });
    await page.goto("/app/more");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in/);
    // Nothing of the first person was ever sent, by anyone.
    expect(state.posts).toEqual([]);
  });
});
