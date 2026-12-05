import type { Browser, Page } from "@playwright/test";
import {
  BASE_URL,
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

/**
 * Sending a quote and the customer's page. The maker works in the test's own
 * page; the customer is always a second, signed-out browser context.
 */

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SECRETS = ["$430.64", "$12.00", "$71.04", "Milling", "margin", "markup"];

const api = async (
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

/** A new shop at the worked example's rate ($71.04 an hour), signed in in `page`. */
async function freshShop(page: Page, label: string, timeZone?: string) {
  await signIn(page.request, uniqueEmail(label), { shopName: `${label} Demo Joinery`, timeZone });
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

/**
 * The worked example: 10 board feet of walnut at $12.00 with 10% waste, Design 1 h,
 * Milling 2 h 30 min, Delivery $50.00, margin 30%, deposit 50%: $615.20, deposit $307.60.
 */
const worked = (title: string, patch: Record<string, unknown> = {}) => ({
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
  customerLines: [
    { description: "A walnut dining table, seats six", quantity: 1, unit: "table" },
    { description: "Delivery and setup in your dining room" },
  ],
  expectedPriceCents: 61520,
  ...patch,
});

async function draft(page: Page, title: string): Promise<string> {
  const { quote } = await api(page, "post", "/api/v1/quotes", { title }, 201);
  await api(page, "put", `/api/v1/quotes/${quote.id}/draft`, worked(title), 200);
  return quote.id as string;
}

/** Sends the draft through the screens: preview first, then send. Returns the link. */
async function sendFromScreen(page: Page, quoteId: string): Promise<string> {
  await page.goto(`/app/quotes/${quoteId}`);
  await page.getByRole("button", { name: "Preview and send" }).click();
  await expect(page).toHaveURL(/\/preview$/);
  await page.getByRole("button", { name: "Send and make the link" }).click();
  const field = page.getByLabel("The link for your customer");
  await expect(field).toHaveValue(new RegExp(`^${BASE_URL}/q/[A-Za-z0-9_-]{43}$`));
  return field.inputValue();
}

async function customer(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const outside: string[] = [];
  page.on("request", (r) => {
    if (!r.url().startsWith(BASE_URL) && !r.url().startsWith("data:")) outside.push(r.url());
  });
  return { context, page, outside };
}

const main = (page: Page) => page.locator("main");

test.describe("sending a quote", () => {
  test("send, copy the link, the customer sees only their copy, approves, and the maker sees it", async ({
    page,
    context,
    browser,
  }) => {
    await freshShop(page, "send");
    const id = await draft(page, "Walnut dining table");
    const problems = watchProblems(page);

    // Step one is the preview; step two sends and shows the link once.
    await page.goto(`/app/quotes/${id}`);
    await page.getByRole("button", { name: "Preview and send" }).click();
    await expect(page).toHaveURL(/\/preview$/);
    const paper = page.getByRole("article", { name: "The customer's quote" });
    await expect(paper).toContainText("$615.20");
    await page.getByRole("button", { name: "Send and make the link" }).click();
    await expect(page.getByText("Shown only once")).toBeVisible();
    const field = page.getByLabel("The link for your customer");
    const url = await field.inputValue();
    expect(url).toMatch(new RegExp(`^${BASE_URL}/q/[A-Za-z0-9_-]{43}$`));

    // Copy: the clipboard holds exactly the link.
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE_URL });
    await page.getByRole("button", { name: "Copy the link" }).click();
    await expect(page.getByText("Copied. Paste it into a text or an email")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

    // Today lists it as waiting on a customer. Before the maker leaves a page the test waits
    // for it to finish loading (here and below), so the browser never cancels a download
    // (the icon) half way and the list of problems stays strict.
    await settle(page);
    await page.goto("/app");
    const waiting = page.getByRole("list", { name: "Waiting on a customer" });
    await expect(waiting).toContainText("Walnut dining table");
    await expect(waiting).toContainText("$615.20");

    // The customer, signed out, in their own browser.
    const c = await customer(browser);
    const response = await c.page.goto(url);
    expect(response?.status()).toBe(200);
    const html = await response!.text();
    for (const secret of SECRETS) expect(html, secret).not.toContain(secret);
    expect(html).not.toMatch(UUID);
    const h = response!.headers();
    expect(h["referrer-policy"]).toBe("no-referrer");
    expect(h["x-robots-tag"]).toBe("noindex, nofollow");
    expect(h["cache-control"]).toContain("no-store");
    expect(h["content-security-policy"]).toContain("default-src 'self'");
    expect(h["x-frame-options"]).toBe("DENY");

    await settle(c.page);
    const copy = c.page.getByRole("article", { name: "The customer's quote" });
    await expect(copy).toContainText("send Demo Joinery");
    await expect(c.page.getByRole("heading", { level: 1 })).toHaveText("Walnut dining table");
    await expect(copy).toContainText("A walnut dining table, seats six");
    await expect(copy).toContainText("1 table");
    await expect(copy).toContainText("Delivery and setup in your dining room");
    await expect(copy).toContainText("$615.20");
    await expect(copy).toContainText("$307.60");
    await expect(c.page).toHaveTitle("Your quote | Benchbook");
    await expect(
      c.page.getByText(
        "When you approve, we record the name you type, the time, and the device and network address you used.",
      ),
    ).toBeVisible();
    const signedOutText = await main(c.page).innerText();
    for (const secret of SECRETS) expect(signedOutText).not.toContain(secret);

    // The page is the same for the signed-in maker: it never looks at who is signed in.
    await settle(page);
    const makerView = await page.goto(url);
    expect(makerView?.status()).toBe(200);
    expect(await main(page).innerText()).toBe(signedOutText);

    // Approve by typing a name.
    await c.page.getByRole("button", { name: "Approve" }).click();
    await expect(c.page.getByText("Type your name to approve.")).toBeVisible();
    await c.page.getByLabel("Your name").fill("Pat Example");
    await c.page.getByRole("button", { name: "Approve" }).click();
    await expect(c.page.getByText(/You approved this quote on/)).toBeVisible();
    await c.page.reload();
    await expect(c.page.getByRole("heading", { name: "Approved" })).toBeVisible();
    await expect(c.page.getByRole("button", { name: "Approve" })).toHaveCount(0);
    expect(c.outside).toEqual([]);
    await c.context.close();

    // The maker's screen says approved after a reload, by what name.
    await settle(page);
    await page.goto(`/app/quotes/${id}`);
    await expect(page.getByRole("heading", { name: "Approved" })).toBeVisible();
    await expect(page.getByText(/Approved by Pat Example on/)).toBeVisible();
    await settle(page);
    await page.goto("/app");
    await expect(page.getByRole("list", { name: "Approved, ready to start" })).toContainText(
      "Walnut dining table",
    );
    // Next cancels its own background page loads when the test moves on; those are not problems.
    expect(problems.filter((p) => !/_rsc=.*ERR_ABORTED/.test(p))).toEqual([]);
  });

  test("turned-off, invented and malformed links get the identical page and status", async ({
    page,
    browser,
  }) => {
    await freshShop(page, "off");
    const id = await draft(page, "Oak bench");
    const url = await sendFromScreen(page, id);

    await page.goto(`/app/quotes/${id}`);
    const links = page.getByRole("list", { name: "Links to this quote" });
    await expect(links).toContainText("Working");
    await page.getByRole("button", { name: "Turn off links" }).click();
    await expect(page.getByText(/Turn off every link to this quote\?/)).toBeVisible();
    await page.getByRole("button", { name: "Yes, turn off the links" }).click();
    await expect(page.getByText("1 link is turned off.")).toBeVisible();
    await expect(links).toContainText("Turned off");

    const c = await customer(browser);
    const seen: { status: number; text: string; title: string }[] = [];
    const invented = `${"Ab9_-".repeat(8)}xyz`;
    expect(invented).toHaveLength(43);
    for (const target of [url, `${BASE_URL}/q/${invented}`, `${BASE_URL}/q/not-a-real-link`]) {
      const res = await c.page.goto(target);
      const h = res!.headers();
      expect(h["referrer-policy"]).toBe("no-referrer");
      expect(h["x-robots-tag"]).toBe("noindex, nofollow");
      expect(h["cache-control"]).toContain("no-store");
      seen.push({
        status: res!.status(),
        text: await main(c.page).innerText(),
        title: await c.page.title(),
      });
    }
    expect(seen[0]!.status).toBe(404);
    expect(seen[0]!.text).toContain("This link is not active. Ask the shop for a new one.");
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
    expect(c.outside).toEqual([]);
    await c.context.close();

    // A new link works again.
    await page.getByRole("button", { name: "Make a new link" }).click();
    const fresh = await page.getByLabel("The link for your customer").inputValue();
    expect(fresh).not.toBe(url);
    const again = await page.request.get(fresh);
    expect(again.status()).toBe(200);
  });

  test("a changed quote: version 1's link can no longer approve once version 2 is out", async ({
    page,
    browser,
  }) => {
    await freshShop(page, "change");
    const id = await draft(page, "Cherry desk");
    const v1 = await sendFromScreen(page, id);

    // The customer has version 1 open.
    const c = await customer(browser);
    await c.page.goto(v1);
    await expect(c.page.getByRole("article")).toContainText("$615.20");

    // The maker changes the quote: a new version, priced again, then sent.
    await page.goto(`/app/quotes/${id}`);
    await page.getByRole("button", { name: "Change this quote" }).click();
    await expect(page.getByText(/The links you sent stop working now/)).toBeVisible();
    await page.getByRole("button", { name: "Yes, start a new version" }).click();
    await expect(page.getByLabel("Margin")).toBeVisible();
    await expect(page.locator(".bb-header__sub")).toContainText("Version 2, draft");
    await page.getByLabel("Margin").fill("35");
    await expect(page.getByRole("region", { name: "Your price" })).toContainText("$662.52");
    await expect(page.locator(".bb-bar__status")).toHaveText("Saved");
    await page.getByRole("button", { name: "Preview and send" }).click();
    await page.getByRole("button", { name: "Send and make the link" }).click();
    const v2 = await page.getByLabel("The link for your customer").inputValue();
    expect(v2).not.toBe(v1);

    // Approving from the old page is refused, in plain words.
    await c.page.getByLabel("Your name").fill("Pat Example");
    await c.page.getByRole("button", { name: "Approve" }).click();
    await expect(
      c.page.getByText("This link is not active. Ask the shop for a new one."),
    ).toBeVisible();
    expect((await c.page.goto(v1))?.status()).toBe(404);
    const now = await c.page.goto(v2);
    expect(now?.status()).toBe(200);
    await expect(c.page.getByRole("article")).toContainText("$662.52");
    await c.context.close();
  });

  test("the approve call sends the private-link headers and refuses another site", async ({
    request,
  }) => {
    const res = await request.post("/api/v1/public/quotes/approve", {
      headers: SAME_ORIGIN,
      data: { token: "x".repeat(43), fingerprint: "0".repeat(64), typedName: "Pat Example" },
    });
    expect(res.status()).toBe(404);
    const h = res.headers();
    expect(h["referrer-policy"]).toBe("no-referrer");
    expect(h["x-robots-tag"]).toBe("noindex, nofollow");
    expect(h["cache-control"]).toContain("no-store");
    expect((await res.json()).error.message).toBe(
      "This link is not active. Ask the shop for a new one.",
    );
    const cross = await request.post("/api/v1/public/quotes/approve", {
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      data: { token: "x".repeat(43), fingerprint: "0".repeat(64), typedName: "Pat Example" },
    });
    expect(cross.status()).toBe(403);
  });

  test("they said yes in person: marked approved by hand, with an in-page check", async ({
    page,
  }) => {
    await freshShop(page, "byhand");
    const id = await draft(page, "Maple shelf");
    await sendFromScreen(page, id);
    await page.goto(`/app/quotes/${id}`);
    await page.getByRole("button", { name: "They said yes in person" }).click();
    await expect(page.getByText(/Mark this quote approved\?/)).toBeVisible();
    await page.getByRole("button", { name: "Not yet" }).click();
    await expect(page.getByText(/Mark this quote approved\?/)).toHaveCount(0);
    await page.getByRole("button", { name: "They said yes in person" }).click();
    await page.getByRole("button", { name: "Yes, mark it approved" }).click();
    await expect(page.getByText(/Marked approved by Demo Maker on/)).toBeVisible();
    await page.reload();
    await expect(page.getByText(/Marked approved by Demo Maker on/)).toBeVisible();
    await expect(page.getByRole("button", { name: "They said yes in person" })).toHaveCount(0);
  });

  test("the customer's page shows times in the shop's own time zone, wherever the customer is", async ({
    page,
    browser,
  }) => {
    // A shop in Hawaii (no daylight saving, so always HST); a customer whose phone is in Tokyo.
    await freshShop(page, "zone", "Pacific/Honolulu");
    const url = await sendFromScreen(page, await draft(page, "Koa side table"));
    const context = await browser.newContext({ timezoneId: "Asia/Tokyo" });
    const c = await context.newPage();
    await c.goto(url);
    await c.getByLabel("Your name").fill("Pat Example");
    await c.getByRole("button", { name: "Approve" }).click();
    // Written by the page's script, on the customer's phone.
    const said = c.getByText(/You approved this quote on/);
    await expect(said).toBeVisible();
    await expect(said).toContainText(/\d{1,2}:\d{2}\s[AP]M HST\./);
    // Written by the server, after a reload.
    await c.reload();
    await expect(c.getByRole("heading", { name: "Approved" })).toBeVisible();
    await expect(c.getByText(/You approved this quote on/)).toContainText(
      /\d{1,2}:\d{2}\s[AP]M HST\./,
    );
    await context.close();
  });

  test("the shop's payment link: https only, and shown to the customer with the deposit", async ({
    page,
    browser,
  }) => {
    await freshShop(page, "paylink");
    await page.goto("/app/more");
    await page.getByRole("link", { name: "Sending quotes" }).click();
    await expect(page).toHaveURL("/app/more/sending");
    await page.getByLabel("Your payment link").fill("http://pay.example.com/demo");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("A payment link must start with https://")).toBeVisible();
    await page.getByLabel("Your payment link").fill("https://pay.example.com/demo");
    await page.getByLabel("Days a quote link works").fill("14");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Your payment link")).toHaveValue("https://pay.example.com/demo");
    await expect(page.getByLabel("Days a quote link works")).toHaveValue("14");

    const id = await draft(page, "Pine crib");
    const url = await sendFromScreen(page, id);
    const c = await customer(browser);
    await c.page.goto(url);
    const pay = c.page.getByRole("link", { name: "Go to the payment page" });
    await expect(pay).toHaveAttribute("href", "https://pay.example.com/demo");
    await expect(pay).toHaveAttribute("rel", /noreferrer/);
    await expect(c.page.getByText(/Their payment page is at pay.example.com/)).toBeVisible();
    // Nothing loads from the payment site until the customer taps it.
    expect(c.outside).toEqual([]);
    await c.context.close();
  });
});

// ---------------------------------------------------------------------------
// Accessibility, small screens and big text on the new screens
// ---------------------------------------------------------------------------

type Screen = {
  name: string;
  /** Opens the screen; returns the page to check. */
  open: (page: Page, browser: Browser) => Promise<Page>;
};

const SCREENS: Screen[] = [
  {
    name: "the customer's page",
    open: async (page, browser) => {
      const id = await draft(page, "A walnut dining table with a long name that wraps");
      const url = await sendFromScreen(page, id);
      const c = await (await browser.newContext()).newPage();
      await c.goto(url);
      return c;
    },
  },
  {
    name: "the customer's page, approved",
    open: async (page, browser) => {
      const id = await draft(page, "Approved table");
      const url = await sendFromScreen(page, id);
      const c = await (await browser.newContext()).newPage();
      await c.goto(url);
      await c.getByLabel("Your name").fill("Pat Example");
      await c.getByRole("button", { name: "Approve" }).click();
      await expect(c.getByText(/You approved this quote on/)).toBeVisible();
      return c;
    },
  },
  {
    name: "the inactive link page",
    open: async (_page, browser) => {
      const c = await (await browser.newContext()).newPage();
      await c.goto(`${BASE_URL}/q/${"Q".repeat(43)}`);
      return c;
    },
  },
  {
    name: "the send step with the link shown",
    open: async (page) => {
      const id = await draft(page, "Sent table");
      await sendFromScreen(page, id);
      return page;
    },
  },
  {
    name: "a sent quote with a check open",
    open: async (page) => {
      const id = await draft(page, "Sent and waiting");
      await sendFromScreen(page, id);
      await page.goto(`/app/quotes/${id}`);
      await settle(page);
      await page.getByRole("button", { name: "Make a new link" }).click();
      await expect(page.getByLabel("The link for your customer")).toBeVisible();
      await page.getByRole("button", { name: "Cancel this quote" }).click();
      return page;
    },
  },
  {
    name: "an approved quote and Today",
    open: async (page, browser) => {
      const id = await draft(page, "Approved and ready");
      const url = await sendFromScreen(page, id);
      const c = await (await browser.newContext()).newPage();
      await c.goto(url);
      await c.getByLabel("Your name").fill("Pat Example");
      await c.getByRole("button", { name: "Approve" }).click();
      await expect(c.getByText(/You approved this quote on/)).toBeVisible();
      await c.context().close();
      await page.goto("/app");
      return page;
    },
  },
];

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode, sending`, () => {
    test.use({ colorScheme: scheme });
    for (const screen of SCREENS) {
      test(`${screen.name} has no serious findings`, async ({ page, browser }) => {
        await freshShop(page, "a11ys");
        const checked = await screen.open(page, browser);
        if (checked !== page) await checked.emulateMedia({ colorScheme: scheme });
        await settle(checked);
        expect(await seriousFindings(checked)).toEqual([]);
      });
    }
  });
}

test.describe("320px wide and twice the text size, sending", () => {
  test.use({ viewport: { width: 320, height: 568 } });
  for (const screen of SCREENS) {
    test(`${screen.name} fits`, async ({ page, browser }) => {
      await freshShop(page, "fits");
      const checked = await screen.open(page, browser);
      await checked.setViewportSize({ width: 320, height: 568 });
      await settle(checked);
      await expectNoSidewaysScroll(checked);
      await doubleText(checked);
      await expectNoSidewaysScroll(checked);
      await expectNotCutOff(
        checked,
        ".bb-header, .bb-btn, .bb-linklist__row, .bb-items li, .bb-paper, .bb-card",
      );
    });
  }
});
