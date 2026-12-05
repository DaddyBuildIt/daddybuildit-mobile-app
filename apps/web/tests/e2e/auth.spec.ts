import {
  BASE_URL,
  doubleText,
  expect,
  expectNoSidewaysScroll,
  expectNotCutOff,
  readCode,
  SAME_ORIGIN,
  seriousFindings,
  settle,
  signIn,
  test,
  uniqueEmail,
  watchProblems,
} from "./support";
import type { Page } from "@playwright/test";

/** Step one of /sign-in: type the address and ask for a code. */
async function askForCode(page: Page, email: string) {
  await page.getByLabel("Your email").fill(email);
  await page.getByRole("button", { name: "Send me a code" }).click();
  await expect(page.getByLabel("6-number code")).toBeVisible();
}

test.describe("signing in end to end", () => {
  test.use({ timezoneId: "America/Denver" });

  test("through the emailed code, set up a shop, stay signed in, then sign out", async ({
    page,
  }) => {
    const problems = watchProblems(page);
    const email = uniqueEmail("e2e");

    // Signed out: /app/quotes goes to sign-in, remembering where it was headed.
    await page.goto("/app/quotes");
    await expect(page).toHaveURL("/sign-in?next=%2Fapp%2Fquotes");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");

    await askForCode(page, email);
    await expect(page.getByLabel("6-number code")).toBeFocused();
    await expect(page.getByLabel("6-number code")).toHaveAttribute("inputmode", "numeric");
    await expect(page.getByLabel("6-number code")).toHaveAttribute("autocomplete", "one-time-code");
    await expect(page.getByText(`We sent a 6-number code to ${email}.`)).toBeVisible();

    const code = await readCode(page.request, email);
    await page.getByLabel("6-number code").fill(code);
    await page.getByRole("button", { name: "Sign in" }).click();

    // A new person has no shop yet: the welcome screen, with the phone's time zone filled in.
    await expect(page).toHaveURL("/welcome?next=%2Fapp%2Fquotes");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Set up your shop");
    await expect(page.getByLabel("Your time zone")).toHaveValue("America/Denver");
    await page.getByLabel("Your shop's name").fill("Walnut Demo Studio");
    await page.getByLabel("Your name").fill("Sam Demo");
    await page.getByRole("button", { name: "Start using Benchbook" }).click();

    // Into the app, where they were headed.
    await expect(page).toHaveURL("/app/quotes");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quotes");

    // A reload keeps them signed in.
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quotes");

    // The landing page now opens the app.
    await page.goto("/");
    await page.getByRole("link", { name: "Open Benchbook" }).click();
    await expect(page).toHaveURL("/app");

    // More shows who and which shop, and signs out.
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "More" })
      .click();
    await expect(page.getByText(email)).toBeVisible();
    await expect(page.getByText("Walnut Demo Studio")).toBeVisible();
    const before = await page.context().cookies();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL("/sign-in");

    // Signed out for real: the app sends them back, and the old cookie no longer works.
    await page.goto("/app/more");
    await expect(page).toHaveURL("/sign-in?next=%2Fapp%2Fmore");
    const old = before.find((c) => c.name === "bb_session")!;
    const replay = await page.request.get("/api/v1/me", {
      headers: { Cookie: `bb_session=${old.value}` },
    });
    expect(replay.status()).toBe(401);

    // This test moves between pages quickly, and leaving a page makes the browser cancel
    // what that page was still loading (Next's background prefetches of the other tabs,
    // the icon). A cancelled request (ERR_ABORTED) is the browser's own doing, not a fault;
    // every other problem, including any answer of 400 or more, still fails the test.
    const cancelled = /^request failed: \S+ net::ERR_ABORTED$/;
    expect(problems.filter((p) => !cancelled.test(p))).toEqual([]);
  });
});

test("a wrong code shows its message next to the field", async ({ page }) => {
  const email = uniqueEmail("wrong");
  await page.goto("/sign-in");
  await askForCode(page, email);
  const code = await readCode(page.request, email);
  const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
  const field = page.getByLabel("6-number code");
  await field.fill(wrong);
  await page.getByRole("button", { name: "Sign in" }).click();
  // The same words for every code that does not work, so they say nothing about the address.
  const message =
    "That code did not work. Check the newest email. A code stops working after 10 minutes, or after 5 wrong tries. Then ask for a new one.";
  await expect(page.getByText(message)).toBeVisible();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveAccessibleDescription(`Problem: ${message}`);
  await expect(field).toBeFocused();
  await expect(page).toHaveURL("/sign-in");

  // The right code still works after one wrong try.
  await field.fill(code);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/welcome");
});

test("a bad address shows its message next to the field", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByLabel("Your email").fill("not-an-email");
  await page.getByRole("button", { name: "Send me a code" }).click();
  await expect(page.getByLabel("Your email")).toHaveAccessibleDescription(
    "Problem: That does not look like an email address. Check it and try again.",
  );
});

test("send a new code after a short wait, and the new code signs in", async ({ page }) => {
  await page.clock.install();
  const email = uniqueEmail("resend");
  await page.goto("/sign-in");
  await askForCode(page, email);
  const resend = page.getByRole("button", { name: "Send a new code" });
  await expect(resend).toBeDisabled();
  await expect(page.getByText(/You can ask for a new code in \d+ seconds/)).toBeVisible();
  await page.clock.runFor(31_000);
  await expect(resend).toBeEnabled();
  await resend.click();
  await expect(page.getByText("We sent a new code. Use the newest email.")).toBeVisible();
  await expect(resend).toBeDisabled();
  await page.getByLabel("6-number code").fill(await readCode(page.request, email));
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/welcome");
});

test("use a different email goes back to the first step", async ({ page }) => {
  await page.goto("/sign-in");
  await askForCode(page, uniqueEmail("different"));
  await page.getByRole("button", { name: "Use a different email" }).click();
  await expect(page.getByLabel("Your email")).toBeFocused();
  await expect(page.getByLabel("6-number code")).toHaveCount(0);
});

test("asking for a code answers the same for a known and an unknown address", async ({
  request,
  member,
}) => {
  const ask = (email: string) =>
    request.post("/api/v1/auth/request-code", { headers: SAME_ORIGIN, data: { email } });
  const known = await ask(member.email);
  const unknown = await ask(uniqueEmail("nobody"));
  expect(known.status()).toBe(200);
  expect(unknown.status()).toBe(known.status());
  expect(await unknown.text()).toBe(await known.text());
  const pick = (h: Record<string, string>) => ({
    type: h["content-type"],
    cache: h["cache-control"],
    cookie: h["set-cookie"],
  });
  expect(pick(unknown.headers())).toEqual(pick(known.headers()));
});

test("the session cookie is HttpOnly, SameSite=Lax, for this host only, and lasts 30 days", async ({
  page,
}) => {
  await page.goto("/");
  await signIn(page.request, uniqueEmail("cookie"));
  const cookie = (await page.context().cookies()).find((c) => c.name === "bb_session");
  expect(cookie).toBeDefined();
  expect(cookie!.httpOnly).toBe(true);
  expect(cookie!.sameSite).toBe("Lax");
  expect(cookie!.path).toBe("/");
  // Host-only: the browser reports the host itself, with no leading dot (no Domain attribute).
  expect(cookie!.domain).toBe("127.0.0.1");
  // Plain http on this machine only: Secure (and the __Host- name) are used whenever
  // APP_URL is https, which the unit tests check (see docs/DECISIONS.md).
  expect(cookie!.secure).toBe(false);
  const days = (cookie!.expires * 1000 - Date.now()) / 86_400_000;
  expect(days).toBeGreaterThan(29.9);
  expect(days).toBeLessThanOrEqual(30);
  // No script on the page can read it.
  expect(await page.evaluate(() => document.cookie)).not.toContain("bb_session");
});

test.describe("a signed-out visitor", () => {
  for (const path of ["/app", "/app/jobs", "/app/more", "/welcome"]) {
    test(`is sent from ${path} to sign in`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(/\/sign-in(\?next=.*)?$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");
    });
  }

  test("is refused by the API", async ({ request }) => {
    const me = await request.get("/api/v1/me");
    expect(me.status()).toBe(401);
    expect(await me.json()).toEqual({
      error: { code: "signed_out", message: "Please sign in again." },
    });
    const shop = await request.post("/api/v1/shops", {
      headers: SAME_ORIGIN,
      data: { shopName: "Nope Demo", yourName: "Nope", timeZone: "UTC" },
    });
    expect(shop.status()).toBe(401);
  });

  test("never gets sent to another site after signing in", async ({ page }) => {
    await page.goto("/sign-in?next=%2F%2Fevil.example%2Fsteal");
    await signIn(page.request, uniqueEmail("redirect"));
    await page.goto("/sign-in?next=%2F%2Fevil.example%2Fsteal");
    expect(new URL(page.url()).origin).toBe(BASE_URL);
  });
});

test("a post from another site is refused, even with a session", async ({ page, as }) => {
  await as("newcomer");
  const res = await page.request.post("/api/v1/shops", {
    headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
    data: { shopName: "Evil Demo", yourName: "Evil", timeZone: "UTC" },
  });
  expect(res.status()).toBe(403);
  expect((await res.json()).error.code).toBe("cross_site");
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme });

    test("the code step, with an error showing, has no serious accessibility findings", async ({
      page,
    }) => {
      await page.goto("/sign-in");
      await askForCode(page, uniqueEmail(`a11y${scheme}`));
      await page.getByLabel("6-number code").fill("000000");
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page.getByText(/That code did not work/)).toBeVisible();
      await settle(page);
      expect(await seriousFindings(page)).toEqual([]);
    });

    test("the welcome form with errors has no serious accessibility findings", async ({
      page,
      as,
    }) => {
      await as("newcomer");
      await page.goto("/welcome");
      await page.getByRole("button", { name: "Start using Benchbook" }).click();
      await expect(page.getByText("Type your shop's name.")).toBeVisible();
      await settle(page);
      expect(await seriousFindings(page)).toEqual([]);
    });
  });
}

test.describe("the code step on a small phone", () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test("does not scroll sideways, even with a long address", async ({ page }) => {
    await page.goto("/sign-in");
    await askForCode(page, uniqueEmail("a-really-quite-long-name-for-a-mailbox-at-a-shop"));
    await settle(page);
    await expectNoSidewaysScroll(page);
  });

  test("works at 200% text size", async ({ page }) => {
    await page.goto("/sign-in");
    await askForCode(page, uniqueEmail("big"));
    await settle(page);
    await doubleText(page);
    await expectNoSidewaysScroll(page);
    await expectNotCutOff(page, ".bb-header, .bb-header__title-row, .bb-btn");
    for (const name of ["Sign in", "Send a new code", "Use a different email"]) {
      await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
    }
  });
});
