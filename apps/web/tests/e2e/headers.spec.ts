import { BASE_URL, expect, ROUTES, settle, test } from "./support";

/** Pages get a nonce in their policy; everything else gets the policy that allows no inline code. */
const PAGES = new Set(["/", "/app", "/kit", "/timer", "/sign-in", "/no-such-page"]);

const POLICY_REST = [
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
];

/** The nonce in a page's policy, after checking the whole policy line. */
function pagePolicyNonce(policy: string | undefined): string {
  const m =
    /^default-src 'self'; script-src 'self' 'nonce-([A-Za-z0-9+/]{22}==)' 'strict-dynamic'; style-src 'self' 'nonce-\1'; (.*)$/.exec(
      policy ?? "",
    );
  expect(m, `page policy: ${policy}`).not.toBeNull();
  expect(m![2]).toBe(POLICY_REST.join("; "));
  return m![1]!;
}

const PERMISSIONS = [
  "accelerometer=()",
  "autoplay=()",
  "browsing-topics=()",
  "camera=()",
  "display-capture=()",
  "geolocation=()",
  "gyroscope=()",
  "hid=()",
  "magnetometer=()",
  "microphone=()",
  "midi=()",
  "payment=()",
  "serial=()",
  "usb=()",
].join(", ");

// /app is visited signed in (as a member), so its own page is checked, not the sign-in page
// it would redirect to. The sign-in routes, an API refusal and plain files get the headers too.
for (const path of [
  "/",
  "/app",
  "/kit",
  "/timer",
  "/sw.js",
  "/sign-in",
  "/api/v1/health",
  "/api/v1/me",
  "/icon.svg",
  "/manifest.webmanifest",
  "/no-such-page",
]) {
  test(`${path} sends the security headers`, async ({ page, as }) => {
    if (path === "/app") await as("member");
    const response = await page.request.get(path, { maxRedirects: 0 });
    if (path === "/app") expect(response.status()).toBe(200);
    const h = response.headers();
    const policy = h["content-security-policy"];
    // One policy only: with two, the browser would enforce both.
    expect(
      response.headersArray().filter((x) => x.name.toLowerCase() === "content-security-policy"),
    ).toHaveLength(1);
    expect(policy).not.toContain("unsafe-inline");
    expect(policy).not.toContain("unsafe-eval");
    if (PAGES.has(path)) {
      pagePolicyNonce(policy);
    } else {
      expect(policy).toBe(
        ["default-src 'self'", "script-src 'self'", "style-src 'self'", ...POLICY_REST].join("; "),
      );
    }
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["permissions-policy"]).toBe(PERMISSIONS);
    expect(h["strict-transport-security"]).toBe("max-age=31536000; includeSubDomains");
    expect(h["cross-origin-opener-policy"]).toBe("same-origin");
    expect(h["x-powered-by"]).toBeUndefined();
  });
}

for (const path of ["/", "/sign-in", "/timer", "/kit", "/q/some-made-up-token", "/no-such-page"]) {
  test(`${path} marks every script and style with this answer's own nonce`, async ({ request }) => {
    const one = await request.get(path, { maxRedirects: 0 });
    const two = await request.get(path, { maxRedirects: 0 });
    const nonce = pagePolicyNonce(one.headers()["content-security-policy"]);
    // A fresh nonce on every answer.
    expect(pagePolicyNonce(two.headers()["content-security-policy"])).not.toBe(nonce);
    const html = await one.text();
    const tags = html.match(/<(script|style)\b[^>]*>/g) ?? [];
    expect(tags.filter((t) => t.startsWith("<script")).length).toBeGreaterThan(0);
    for (const tag of tags) expect(tag, tag).toContain(`nonce="${nonce}"`);
    // No inline style attributes in the markup: the policy would refuse them.
    expect(html).not.toMatch(/<[^>]+\sstyle="/);
  });
}

test("the redirect away from /app for a signed-out visitor sends the security headers too", async ({
  request,
}) => {
  const response = await request.get("/app", { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  pagePolicyNonce(response.headers()["content-security-policy"]);
  expect(response.headers()["x-frame-options"]).toBe("DENY");
});

test("signed-in pages and API answers are never cached", async ({ page, as }) => {
  await as("member");
  for (const path of ["/app", "/app/more", "/api/v1/me"]) {
    const response = await page.request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(200);
    expect(response.headers()["cache-control"], path).toContain("no-store");
  }
});

test("the service worker file is always checked with the server and the policy lets it run", async ({
  request,
}) => {
  const response = await request.get("/sw.js", { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  const h = response.headers();
  expect(h["cache-control"]).toBe("no-cache");
  expect(h["content-type"]).toMatch(/javascript/);
  expect(h["content-security-policy"]).toContain("worker-src 'self'");
});

test("the timer page is always checked with the server, and nothing else in the policy is loosened", async ({
  request,
}) => {
  const response = await request.get("/timer", { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-cache");
  pagePolicyNonce(response.headers()["content-security-policy"]);
});

test("pages run under their policy with nothing refused", async ({ page, as }) => {
  await as("member");
  const refused: string[] = [];
  await page.exposeFunction("reportRefused", (line: string) => refused.push(line));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) =>
      (window as unknown as { reportRefused: (s: string) => void }).reportRefused(
        `${location.pathname}: ${e.violatedDirective} ${e.blockedURI}`,
      ),
    );
  });
  // Every signed-in screen in the list of routes, so a new screen is checked the day it is added.
  const signedIn = ROUTES.filter((r) => r.as === "member").map((r) => r.path);
  expect(signedIn).toContain("/app/more/numbers");
  expect(signedIn).toContain("/app/more/plan");
  for (const path of ["/", "/sign-in", "/timer", "/kit", ...signedIn]) {
    await page.goto(path);
    await settle(page);
  }
  // Moving inside the app (no full page load) runs under the same policy.
  await page.goto("/app/more");
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Quotes", exact: true })
    .click();
  await expect(page).toHaveURL(/\/app\/quotes$/);
  await settle(page);
  expect(refused).toEqual([]);
});

test("markup slipped into a page cannot run script", async ({ page }) => {
  await page.goto("/sign-in");
  await settle(page);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { injected?: boolean };
    const refused: string[] = [];
    document.addEventListener("securitypolicyviolation", (e) => refused.push(e.effectiveDirective));
    // What a cross-site scripting attack puts in a page: markup with an inline handler.
    const holder = document.createElement("div");
    holder.innerHTML = '<img src="/no-such-picture" onerror="window.injected = true">';
    document.body.append(holder);
    await new Promise((r) => setTimeout(r, 500));
    return { ran: w.injected === true, refused };
  });
  expect(result.ran).toBe(false);
  expect(result.refused).toContain("script-src-attr");
});

test("a customer's page keeps its private headers and is not touched by the worker rules", async ({
  request,
}) => {
  const response = await request.get("/q/some-made-up-token", { maxRedirects: 0 });
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(response.headers()["referrer-policy"]).toBe("no-referrer");
  expect(response.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  expect(response.headers()["x-frame-options"]).toBe("DENY");
  pagePolicyNonce(response.headers()["content-security-policy"]);
});

test("a customer's page sends no Referer, not even to this site", async ({ page }) => {
  const referers: (string | undefined)[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/health")) referers.push(r.headers()["referer"]);
  });
  await page.goto("/q/some-made-up-token");
  await page.evaluate(() => fetch("/api/v1/health").then((r) => r.text()));
  expect(referers.map((r) => r ?? "")).toEqual([""]);
  // The page also says so itself, in case a host ever drops the header.
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
});

test("the public approve call sends the private-link headers too", async ({ request }) => {
  const response = await request.post("/api/v1/public/quotes/approve", {
    headers: { Origin: BASE_URL, "Content-Type": "application/json" },
    data: {},
    maxRedirects: 0,
  });
  expect(response.headers()["referrer-policy"]).toBe("no-referrer");
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(response.headers()["x-frame-options"]).toBe("DENY");
});
