import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test as base,
  type APIRequest,
  type APIRequestContext,
  type BrowserContext,
  type Cookie,
  type Page,
} from "@playwright/test";

/**
 * Who visits a page:
 * - "visitor": not signed in;
 * - "member": signed in, with a shop (most of /app);
 * - "newcomer": signed in, no shop yet (/welcome).
 */
export type Visitor = "visitor" | "member" | "newcomer";

/** Every address a person can reach, who can reach it, and the heading it should show. */
export const ROUTES: readonly { path: string; heading: string; as: Visitor }[] = [
  { path: "/", heading: "Know what a job has to cost.", as: "visitor" },
  { path: "/sign-in", heading: "Sign in", as: "visitor" },
  { path: "/welcome", heading: "Set up your shop", as: "newcomer" },
  { path: "/app", heading: "Today", as: "member" },
  { path: "/app/quotes", heading: "Quotes", as: "member" },
  { path: "/app/quotes/new", heading: "New quote", as: "member" },
  { path: "/app/jobs", heading: "Jobs", as: "member" },
  { path: "/app/more", heading: "More", as: "member" },
  { path: "/app/more/shop-rate", heading: "Shop rate", as: "member" },
  { path: "/app/more/kinds", heading: "Kinds of job", as: "member" },
  { path: "/app/more/lessons", heading: "What your jobs taught you", as: "member" },
  { path: "/app/more/numbers", heading: "Your numbers", as: "member" },
  { path: "/app/more/customers", heading: "Customers", as: "member" },
  { path: "/app/more/sending", heading: "Sending quotes", as: "member" },
  { path: "/app/more/plan", heading: "Plan", as: "member" },
  { path: "/app/more/your-data", heading: "Your data", as: "member" },
  { path: "/app/more/your-data/delete", heading: "Delete your shop", as: "member" },
  { path: "/app/more/activity", heading: "Activity", as: "member" },
  { path: "/timer", heading: "Timer", as: "visitor" },
  { path: "/goodbye", heading: "Your shop is deleted", as: "visitor" },
  { path: "/kit", heading: "UI kit", as: "visitor" },
];

/** Collects console errors, page errors and failed requests so a test can check there were none. */
export function watchProblems(page: Page) {
  const problems: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  page.on("requestfailed", (r) =>
    problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`),
  );
  page.on("response", (r) => {
    if (r.status() >= 400) problems.push(`status ${r.status()}: ${r.url()}`);
  });
  return problems;
}

/** Waits until fonts are loaded, so layout checks measure the real text. */
export async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

export async function expectNoSidewaysScroll(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll, "page is wider than the screen").toBeLessThanOrEqual(client);
}

/** Serious and critical axe findings on the page, as readable lines. */
export async function seriousFindings(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .analyze();
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

/** Doubles the text size, as a phone's largest text setting would. */
export async function doubleText(page: Page) {
  // Set on the page itself rather than as an added style tag, which the content policy
  // (no inline style without the page's nonce) rightly refuses.
  await page.evaluate(() =>
    document.documentElement.style.setProperty("font-size", "200%", "important"),
  );
  await page.evaluate(() => document.fonts.ready);
}

/** Nothing inside the element may be wider than the element, which would cut it off or spill out. */
export async function expectNotCutOff(page: Page, selector: string) {
  const bad = await page.evaluate((sel) => {
    const out: string[] = [];
    document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
      if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.textContent?.trim()} is cut off`);
    });
    return out;
  }, selector);
  expect(bad).toEqual([]);
}

// ---------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------

/** Matches playwright.config.ts. */
export const BASE_URL = `http://127.0.0.1:${process.env.BB_E2E_PORT ?? 3200}`;

/** The headers a browser adds to a post from our own page (the API refuses posts without them). */
export const SAME_ORIGIN = { Origin: BASE_URL, "Content-Type": "application/json" };

let counter = 0;

/** A made-up address no other test uses (each address may ask for only 5 codes an hour). */
export function uniqueEmail(label: string): string {
  const id = `${Date.now().toString(36)}${process.pid.toString(36)}${(counter++).toString(36)}`;
  return `${label}.${id}@example.com`.toLowerCase();
}

/** The newest code emailed to an address, read through the test-only outbox route. */
export async function readCode(request: APIRequestContext, email: string): Promise<string> {
  const res = await request.get(`/api/v1/test/outbox?email=${encodeURIComponent(email)}`);
  expect(res.status(), "the test outbox route (is BB_TEST_HOOKS=1 set?)").toBe(200);
  const body = (await res.json()) as { code: string | null };
  expect(body.code).toMatch(/^\d{6}$/);
  return body.code!;
}

/**
 * Signs in through the real sign-in routes: ask for a code, read it from the
 * outbox, check it. The session cookie lands in `request`'s cookie jar (for
 * `page.request`, that is the page's browser context). Optionally sets up a
 * shop the same way the welcome screen does.
 */
export async function signIn(
  request: APIRequestContext,
  email: string,
  options: { shopName?: string; timeZone?: string } = {},
): Promise<void> {
  const asked = await request.post("/api/v1/auth/request-code", {
    headers: SAME_ORIGIN,
    data: { email },
  });
  expect(asked.status(), "request-code").toBe(200);
  const code = await readCode(request, email);
  const verified = await request.post("/api/v1/auth/verify-code", {
    headers: SAME_ORIGIN,
    data: { email, code },
  });
  expect(verified.status(), "verify-code").toBe(200);
  if (options.shopName) {
    const shop = await request.post("/api/v1/shops", {
      headers: SAME_ORIGIN,
      data: {
        shopName: options.shopName,
        yourName: "Demo Maker",
        timeZone: options.timeZone ?? "America/New_York",
      },
    });
    expect(shop.status(), "create shop").toBe(201);
  }
}

export interface Account {
  email: string;
  cookies: Cookie[];
}

async function makeAccount(
  playwright: { request: APIRequest },
  label: string,
  shopName?: string,
): Promise<Account> {
  const request = await playwright.request.newContext({ baseURL: BASE_URL });
  const email = uniqueEmail(label);
  await signIn(request, email, { shopName });
  const { cookies } = await request.storageState();
  await request.dispose();
  return { email, cookies };
}

/** Puts an account's session cookie in a browser context. */
export async function useAccount(context: BrowserContext, account: Account): Promise<void> {
  await context.addCookies(account.cookies);
}

/**
 * Playwright's `test` with two signed-in accounts per worker, made through
 * the real sign-in flow once and shared by that worker's tests:
 *
 * - `member`: has a shop ("Demo Joinery").
 * - `newcomer`: signed in, no shop yet.
 *
 * `as(visitor)` puts the right one (or none) in the page's context. A test
 * that signs out must sign in on its own (with `signIn`), so it never ends a
 * session another test is using.
 */
export const test = base.extend<
  { as: (who: Visitor) => Promise<Account | null> },
  { member: Account; newcomer: Account }
>({
  member: [
    async ({ playwright }, provide, info) => {
      await provide(await makeAccount(playwright, `member${info.workerIndex}`, "Demo Joinery"));
    },
    { scope: "worker" },
  ],
  newcomer: [
    async ({ playwright }, provide, info) => {
      await provide(await makeAccount(playwright, `newcomer${info.workerIndex}`));
    },
    { scope: "worker" },
  ],
  as: async ({ context, member, newcomer }, provide) => {
    await provide(async (who) => {
      const account = who === "member" ? member : who === "newcomer" ? newcomer : null;
      if (account) await useAccount(context, account);
      return account;
    });
  },
});

export { expect };
