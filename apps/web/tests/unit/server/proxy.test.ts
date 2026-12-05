// @vitest-environment node
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { proxy } from "@/proxy";
import { setConfigForTests } from "@/server/config";
import { MemoryRateLimiter, setRateLimiterForTests } from "@/server/rate-limit";
import { APP_URL, testConfig } from "./harness";

const TOKEN = "A".repeat(43);

const visit = (path: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(`${APP_URL}${path}`, { headers }));

beforeEach(() => {
  setConfigForTests(testConfig());
  setRateLimiterForTests(new MemoryRateLimiter());
});
afterAll(() => {
  setConfigForTests(undefined);
  setRateLimiterForTests(undefined);
});

describe("the proxy on the customer's quote page", () => {
  it("never sends a signed-out visitor to sign in, and marks the page never to be cached", async () => {
    const res = await visit(`/q/${TOKEN}`, { "x-forwarded-for": "192.0.2.1" });
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
    // The same with a session cookie: the page does not look at it.
    const signedIn = await visit(`/q/${TOKEN}`, {
      "x-forwarded-for": "192.0.2.1",
      cookie: "bb_session=whatever",
    });
    expect(signedIn.status).toBe(200);
    expect(signedIn.headers.get("location")).toBeNull();
  });

  it("allows 60 opens a minute per address, then answers 429 without the page", async () => {
    for (let i = 0; i < 60; i++) {
      expect((await visit(`/q/${TOKEN}`, { "x-forwarded-for": "192.0.2.2" })).status).toBe(200);
    }
    const blocked = await visit(`/q/${TOKEN}`, { "x-forwarded-for": "192.0.2.2" });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(blocked.headers.get("cache-control")).toBe("no-store");
    expect(await blocked.text()).not.toContain(TOKEN);
    expect((await visit(`/q/${TOKEN}`, { "x-forwarded-for": "192.0.2.3" })).status).toBe(200);
  });

  it("still sends a signed-out visitor of /app to sign in", async () => {
    const res = await visit("/app/quotes");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/sign-in");
  });
});

describe("the proxy's content policy", () => {
  afterEach(() => vi.unstubAllEnvs());

  const nonceIn = (policy: string | null) => /'nonce-([^']+)'/.exec(policy ?? "")?.[1];

  for (const path of [
    "/",
    "/sign-in",
    "/timer",
    "/kit",
    `/q/${TOKEN}`,
    "/app/quotes",
    "/welcome",
  ]) {
    it(`gives ${path} a fresh nonce, on the request for Next and on the answer for the browser`, async () => {
      vi.stubEnv("NODE_ENV", "production");
      const one = await visit(path, { cookie: "bb_session=whatever" });
      const two = await visit(path, { cookie: "bb_session=whatever" });
      const policy = one.headers.get("content-security-policy");
      const nonce = nonceIn(policy);
      expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      expect(nonceIn(two.headers.get("content-security-policy"))).not.toBe(nonce);
      expect(policy).not.toMatch(/unsafe-/);
      // Next reads the nonce from the request's policy: the proxy hands it on.
      expect(one.headers.get("x-middleware-request-content-security-policy")).toBe(policy);
    });
  }

  it("puts the policy on the redirect to sign-in and on a refused customer page too", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const redirect = await visit("/app");
    expect(redirect.status).toBe(307);
    expect(nonceIn(redirect.headers.get("content-security-policy"))).toBeTruthy();
    for (let i = 0; i < 60; i++) await visit(`/q/${TOKEN}`, { "x-forwarded-for": "192.0.2.9" });
    const blocked = await visit(`/q/${TOKEN}`, { "x-forwarded-for": "192.0.2.9" });
    expect(blocked.status).toBe(429);
    expect(nonceIn(blocked.headers.get("content-security-policy"))).toBeTruthy();
  });
});
