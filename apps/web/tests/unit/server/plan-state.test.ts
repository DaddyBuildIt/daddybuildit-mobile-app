// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ConfigError, DEFAULT_PLAN_SETTINGS, loadConfig, setConfigForTests } from "@/server/config";
import { LIVE_STATUSES, isLive, planSettings, planStateFor } from "@/server/plan";

const base = { closedJobs: 0, freeLimit: 3, subscriptionStatus: null as string | null };

describe("the plan state", () => {
  it("is free below the limit", () => {
    expect(planStateFor({ ...base, closedJobs: 0 })).toBe("free");
    expect(planStateFor({ ...base, closedJobs: 2 })).toBe("free");
  });

  it("is limit_reached at and above the limit with no subscription", () => {
    expect(planStateFor({ ...base, closedJobs: 3 })).toBe("limit_reached");
    expect(planStateFor({ ...base, closedJobs: 9 })).toBe("limit_reached");
  });

  it("a limit of 0 is reached at once", () => {
    expect(planStateFor({ ...base, freeLimit: 0 })).toBe("limit_reached");
  });

  it.each([
    ["trialing", true],
    ["active", true],
    ["past_due", true],
    ["canceled", false],
    ["incomplete", false],
    ["incomplete_expired", false],
    ["unpaid", false],
    ["paused", false],
  ])("a %s subscription counts as live: %s", (status, live) => {
    expect(isLive(status)).toBe(live);
    for (const closedJobs of [0, 2, 3, 20]) {
      const state = planStateFor({ closedJobs, freeLimit: 3, subscriptionStatus: status });
      if (live) expect(state).toBe("subscribed");
      else expect(state).toBe(closedJobs >= 3 ? "limit_reached" : "free");
    }
  });

  it("names exactly the live statuses, and no row at all is not live", () => {
    expect([...LIVE_STATUSES].sort()).toEqual(["active", "past_due", "trialing"]);
    expect(isLive(null)).toBe(false);
    expect(isLive(undefined)).toBe(false);
  });
});

describe("the plan settings", () => {
  it("default to $39 a month, 3 free closed jobs, and not enforced", () => {
    expect(loadConfig({ NODE_ENV: "development" }).plan).toEqual({
      priceCents: 3900,
      freeClosedJobs: 3,
      enforced: false,
    });
    expect(DEFAULT_PLAN_SETTINGS.enforced).toBe(false);
  });

  it("are read from the environment", () => {
    expect(
      loadConfig({
        BB_PLAN_PRICE_CENTS: "4900",
        BB_FREE_CLOSED_JOBS: "5",
        BB_PLAN_LIMIT_ENFORCED: "1",
      }).plan,
    ).toEqual({ priceCents: 4900, freeClosedJobs: 5, enforced: true });
    expect(loadConfig({ BB_FREE_CLOSED_JOBS: "0" }).plan.freeClosedJobs).toBe(0);
  });

  it("refuse a bad value with a clear message", () => {
    for (const env of [
      { BB_PLAN_PRICE_CENTS: "39.5" },
      { BB_PLAN_PRICE_CENTS: "free" },
      { BB_PLAN_PRICE_CENTS: "5" },
      { BB_FREE_CLOSED_JOBS: "-1" },
      { BB_FREE_CLOSED_JOBS: "2.5" },
      { BB_PLAN_LIMIT_ENFORCED: "yes" },
    ]) {
      expect(() => loadConfig(env), JSON.stringify(env)).toThrow(ConfigError);
    }
  });

  it("ignore the browser-test cookie unless the test hooks are on", () => {
    const cookie = "bb_test_plan=enforce.1";
    const off = loadConfig({ NODE_ENV: "test" });
    expect(planSettings(off, cookie)).toEqual(off.plan);
    const real = loadConfig({
      DATABASE_URL: "postgres://web@db.example.com:5432/benchbook",
      SESSION_SECRET: "a-long-random-secret-for-tests-0123456789",
      APP_URL: "https://app.example.com",
      BB_TEST_HOOKS: "1",
    });
    expect(planSettings(real, cookie)).toEqual(real.plan);
  });

  it("take the browser-test cookie only with the test hooks on the in-process database", () => {
    const hooks = loadConfig({ BB_TEST_HOOKS: "1" });
    setConfigForTests(hooks);
    try {
      expect(planSettings(hooks, "a=b; bb_test_plan=enforce.1")).toEqual({
        priceCents: 3900,
        freeClosedJobs: 1,
        enforced: true,
      });
      expect(planSettings(hooks, "bb_test_plan=enforce.x")).toEqual(hooks.plan);
      expect(planSettings(hooks, null)).toEqual(hooks.plan);
    } finally {
      setConfigForTests(undefined);
    }
  });
});
