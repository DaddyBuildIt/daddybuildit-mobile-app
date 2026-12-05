import { expect, test } from "@playwright/test";

for (const path of ["/", "/app", "/kit", "/api/v1/health", "/no-such-page"]) {
  test(`${path} sends the security headers`, async ({ request }) => {
    const response = await request.get(path);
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
