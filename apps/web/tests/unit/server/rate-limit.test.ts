// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { setConfigForTests } from "@/server/config";
import {
  getRateLimiter,
  MemoryRateLimiter,
  setRateLimiterForTests,
  STORES,
} from "@/server/rate-limit";
import { rateLimiterContract } from "../rate-limiter-contract";
import { testConfig } from "./harness";

rateLimiterContract("memory", (now) => new MemoryRateLimiter({ now }));

describe("choosing the store by setting", () => {
  afterEach(() => {
    setConfigForTests(undefined);
    setRateLimiterForTests(undefined);
  });

  it("uses the in-memory store when RATE_LIMIT_STORE is not set", () => {
    setConfigForTests(testConfig());
    setRateLimiterForTests(undefined);
    expect(getRateLimiter()).toBeInstanceOf(MemoryRateLimiter);
  });

  it("uses the store the setting names, once per process", () => {
    setConfigForTests(testConfig({ RATE_LIMIT_STORE: "memory" }));
    setRateLimiterForTests(undefined);
    const made: MemoryRateLimiter[] = [];
    const original = STORES.memory;
    STORES.memory = () => {
      const l = new MemoryRateLimiter();
      made.push(l);
      return l;
    };
    try {
      expect(getRateLimiter()).toBe(getRateLimiter());
      expect(made).toHaveLength(1);
      expect(getRateLimiter()).toBe(made[0]);
    } finally {
      STORES.memory = original;
    }
  });
});

describe("the in-memory rate limiter", () => {
  const rule = { limit: 3, windowMs: 60_000 };

  it("allows the limit, refuses the next call, and says how long to wait", async () => {
    let now = 1_000_000;
    const limiter = new MemoryRateLimiter({ now: () => now });
    for (let i = 0; i < 3; i++) expect((await limiter.hit("k", rule)).allowed).toBe(true);
    const refused = await limiter.hit("k", rule);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(60);
    now += 30_000;
    expect((await limiter.hit("k", rule)).retryAfterSeconds).toBe(30);
  });

  it("starts again when the window has passed", async () => {
    let now = 0;
    const limiter = new MemoryRateLimiter({ now: () => now });
    for (let i = 0; i < 4; i++) await limiter.hit("k", rule);
    expect((await limiter.hit("k", rule)).allowed).toBe(false);
    now += 60_000;
    expect((await limiter.hit("k", rule)).allowed).toBe(true);
  });

  it("counts each key on its own", async () => {
    const limiter = new MemoryRateLimiter();
    for (let i = 0; i < 3; i++) await limiter.hit("a", rule);
    expect((await limiter.hit("a", rule)).allowed).toBe(false);
    expect((await limiter.hit("b", rule)).allowed).toBe(true);
  });

  it("does not grow without end", async () => {
    let now = 0;
    const limiter = new MemoryRateLimiter({ now: () => now, maxKeys: 10 });
    for (let i = 0; i < 100; i++) {
      now += 1;
      await limiter.hit(`key-${i}`, rule);
    }
    // The newest key is still counted.
    for (let i = 0; i < 2; i++) await limiter.hit("key-99", rule);
    expect((await limiter.hit("key-99", rule)).allowed).toBe(false);
  });
});
