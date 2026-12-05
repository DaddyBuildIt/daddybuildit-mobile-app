import { expect, test } from "./support";

// /app is visited signed in (as a member), so its own page is checked, not the sign-in page
// it would redirect to. The sign-in routes and an API refusal get the headers too.
for (const path of [
  "/",
  "/app",
  "/kit",
  "/timer",
  "/sw.js",
  "/sign-in",
  "/api/v1/health",
  "/api/v1/me",
  "/no-such-page",
]) {
  test(`${path} sends the security headers`, async ({ page, as }) => {
    if (path === "/app") await as("member");
    const response = await page.request.get(path, { maxRedirects: 0 });
    if (path === "/app") expect(response.status()).toBe(200);
    const h = response.headers();
    expect(h["content-security-policy"]).toContain("default-src 'self'");
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(h["content-security-policy"]).toContain("object-src 'none'");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["permissions-policy"]).toContain("camera=()");
    expect(h["x-powered-by"]).toBeUndefined();
  });
}

test("the redirect away from /app for a signed-out visitor sends the security headers too", async ({
  request,
}) => {
  const response = await request.get("/app", { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(response.headers()["content-security-policy"]).toContain("default-src 'self'");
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
  expect(response.headers()["content-security-policy"]).toBe(
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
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
    ].join("; "),
  );
});

test("a customer's page keeps its private headers and is not touched by the worker rules", async ({
  request,
}) => {
  const response = await request.get("/q/some-made-up-token", { maxRedirects: 0 });
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(response.headers()["referrer-policy"]).toBe("no-referrer");
  expect(response.headers()["x-robots-tag"]).toBe("noindex, nofollow");
});
