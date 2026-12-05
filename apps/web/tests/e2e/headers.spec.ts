import { expect, test } from "./support";

// /app is visited signed in (as a member), so its own page is checked, not the sign-in page
// it would redirect to. The sign-in routes and an API refusal get the headers too.
for (const path of [
  "/",
  "/app",
  "/kit",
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
