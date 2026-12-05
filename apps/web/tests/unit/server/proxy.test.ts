// @vitest-environment node
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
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
