import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { BASE_URL, expect, SAME_ORIGIN, settle, signIn, uniqueEmail } from "./support";

/** Helpers for the timer page and service worker tests. Made-up shops and jobs only. */

export const api = async (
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

/** A new shop at the worked example's rate, signed in in `page`. Returns the made-up email. */
export async function freshShop(page: Page, label: string): Promise<string> {
  const email = uniqueEmail(label);
  await signIn(page.request, email, { shopName: `${label} Demo Joinery` });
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
  return email;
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

/** An approved quote with a job started from it, the way jobs.spec.ts does it. */
export async function jobFor(page: Page, title: string): Promise<{ jobId: string }> {
  const { quote } = await api(page, "post", "/api/v1/quotes", { title }, 201);
  await api(page, "put", `/api/v1/quotes/${quote.id}/draft`, worked(title), 200);
  await page.goto(`/app/quotes/${quote.id}`);
  await page.getByRole("button", { name: "Preview and send" }).click();
  await expect(page).toHaveURL(/\/preview$/);
  await page.getByRole("button", { name: "Send and make the link" }).click();
  await expect(page.getByLabel("The link for your customer")).toHaveValue(
    new RegExp(`^${BASE_URL}/q/`),
  );
  await api(page, "post", `/api/v1/quotes/${quote.id}/close`, { outcome: "approved" }, 200);
  const { job } = await api(page, "post", "/api/v1/jobs", { quoteId: quote.id }, 201, {
    "Idempotency-Key": randomUUID(),
  });
  return { jobId: job.id as string };
}

/** What the page can read of the service worker's kept files: every cache and the addresses in it. */
export async function keptFiles(page: Page): Promise<Record<string, string[]>> {
  return page.evaluate(async () => {
    const out: Record<string, string[]> = {};
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      out[name] = (await cache.keys()).map((r) => {
        const u = new URL(r.url);
        return u.pathname + u.search;
      });
    }
    return out;
  });
}

/** Waits until the worker is running and a whole generation (with the timer page) is kept. */
export async function waitForKept(page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          for (const name of await caches.keys()) {
            if (await (await caches.open(name)).match("/timer")) return true;
          }
          return false;
        }),
      { message: "the timer page is kept on the phone" },
    )
    .toBe(true);
}

/** Waits until the phone has saved who is signed in and the job list (what /timer reads offline). */
export async function waitForJobsOnPhone(page: Page, count = 1) {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<number>((resolve) => {
              const open = indexedDB.open("benchbook-offline");
              open.onerror = () => resolve(-1);
              open.onsuccess = () => {
                const db = open.result;
                if (!db.objectStoreNames.contains("profile")) {
                  db.close();
                  resolve(-1);
                  return;
                }
                const get = db.transaction("profile").objectStore("profile").get("me");
                get.onsuccess = () => {
                  const row = get.result as { jobs?: unknown[] } | undefined;
                  db.close();
                  resolve(row?.jobs ? row.jobs.length : -1);
                };
                get.onerror = () => {
                  db.close();
                  resolve(-1);
                };
              };
            }),
        ),
      { message: "the job list is saved on the phone" },
    )
    .toBe(count);
}

/** Signed in with one job: opens the app once with signal, so the phone has kept the page and the job. */
export async function phoneReady(page: Page, label: string, title = "Walnut dining table") {
  const email = await freshShop(page, label);
  const { jobId } = await jobFor(page, title);
  await page.goto("/app");
  await settle(page);
  await waitForKept(page);
  await waitForJobsOnPhone(page);
  return { email, jobId, title };
}

/**
 * The timer page at its fullest, for the look-and-fit sweeps: a job on the
 * phone, a timer running, and an entry waiting (the signal is switched off
 * for the last step, and stays off).
 */
export async function busyTimerPage(
  page: Page,
  context: import("@playwright/test").BrowserContext,
  label: string,
) {
  await phoneReady(page, label, "A long walnut dining table with a very long made-up name");
  await page.goto("/timer");
  await expect(page.getByLabel("Job")).toBeVisible();
  await page.getByRole("button", { name: "Start the timer" }).click();
  await expect(page.getByRole("timer", { name: "Time so far" })).toBeVisible();
  await context.setOffline(true);
  await page.getByLabel("Minutes").fill("20");
  await page.getByRole("button", { name: "Add this time" }).click();
  await expect(page.getByText("1 entry waiting to send")).toBeVisible();
  await settle(page);
}
