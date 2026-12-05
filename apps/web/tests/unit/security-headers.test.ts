// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { contentSecurityPolicy, newNonce, securityHeaders } from "@/lib/security-headers";

const directive = (policy: string, name: string) =>
  policy
    .split("; ")
    .find((d) => d.startsWith(`${name} `))
    ?.split(" ")
    .slice(1) ?? [];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("the content policy", () => {
  it("never allows inline script, in production or in development, with or without a nonce", () => {
    for (const dev of [false, true]) {
      for (const nonce of [undefined, newNonce()]) {
        const scripts = directive(contentSecurityPolicy({ nonce, dev }), "script-src");
        expect(scripts).not.toContain("'unsafe-inline'");
        expect(scripts[0]).toBe("'self'");
      }
    }
  });

  it("in production allows only scripts and styles marked with the page's nonce, and no eval", () => {
    const nonce = newNonce();
    const policy = contentSecurityPolicy({ nonce, dev: false });
    expect(directive(policy, "script-src")).toEqual([
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
    ]);
    expect(directive(policy, "style-src")).toEqual(["'self'", `'nonce-${nonce}'`]);
    expect(policy).not.toMatch(/unsafe-/);
    expect(directive(policy, "frame-ancestors")).toEqual(["'none'"]);
    expect(directive(policy, "object-src")).toEqual(["'none'"]);
  });

  it("gives development only what the dev server needs", () => {
    const policy = contentSecurityPolicy({ nonce: "abc", dev: true });
    expect(directive(policy, "script-src")).toEqual([
      "'self'",
      "'nonce-abc'",
      "'strict-dynamic'",
      "'unsafe-eval'",
    ]);
    expect(directive(policy, "style-src")).toEqual(["'self'", "'unsafe-inline'"]);
  });

  it("makes a fresh, unguessable nonce each time", () => {
    const seen = new Set(Array.from({ length: 200 }, () => newNonce()));
    expect(seen.size).toBe(200);
    for (const n of seen) expect(n).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });

  it("next.config.ts sends no inline script or eval in a production build", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const config = (await import("../../next.config")).default;
    const rules = await config.headers!();
    const all = rules.flatMap((r) => r.headers);
    const policies = all.filter((h) => h.key === "Content-Security-Policy").map((h) => h.value);
    expect(policies).toHaveLength(1);
    expect(policies[0]).not.toMatch(/unsafe-/);
    expect(directive(policies[0]!, "script-src")).toEqual(["'self'"]);
    expect(securityHeaders(false).find((h) => h.key === "Content-Security-Policy")!.value).toBe(
      policies[0],
    );
  });
});
