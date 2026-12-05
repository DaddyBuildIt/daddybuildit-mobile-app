import { describe, expect, it } from "vitest";
import type { RateLimiter } from "@/server/rate-limit";

/**
 * What every rate-limit store must do, whatever it keeps its counts in. The
 * in-memory store runs these in rate-limit.test.ts. A shared store (Postgres
 * or Redis) added later runs the very same tests, with `make` handing it a
 * clock the test moves. Not a test file on its own (no .test in the name).
 */
export function rateLimiterContract(
  name: string,
  make: (now: () => number) => RateLimiter | Promise<RateLimiter>,
) {
  describe(`the ${name} rate-limit store keeps the contract`, () => {
    const rule = { limit: 3, windowMs: 60_000 };
    let n = 0;
    const key = () => `contract-${name}-${Date.now()}-${++n}`;

    it("allows the limit, refuses the next call, and says how long to wait", async () => {
      let now = 1_000_000;
      const limiter = await make(() => now);
      const k = key();
      for (let i = 0; i < 3; i++) expect((await limiter.hit(k, rule)).allowed).toBe(true);
      expect(await limiter.hit(k, rule)).toEqual({ allowed: false, retryAfterSeconds: 60 });
      now += 30_500;
      expect(await limiter.hit(k, rule)).toEqual({ allowed: false, retryAfterSeconds: 30 });
    });

    it("starts again when the window has passed", async () => {
      let now = 2_000_000;
      const limiter = await make(() => now);
      const k = key();
      for (let i = 0; i < 4; i++) await limiter.hit(k, rule);
      now += 60_000;
      expect(await limiter.hit(k, rule)).toEqual({ allowed: true, retryAfterSeconds: 0 });
    });

    it("counts each key on its own", async () => {
      const limiter = await make(() => 3_000_000);
      const a = key();
      const b = key();
      for (let i = 0; i < 3; i++) await limiter.hit(a, rule);
      expect((await limiter.hit(a, rule)).allowed).toBe(false);
      expect((await limiter.hit(b, rule)).allowed).toBe(true);
    });

    it("never lets more than the limit through when calls come at the same moment", async () => {
      const limiter = await make(() => 4_000_000);
      const k = key();
      const verdicts = await Promise.all(Array.from({ length: 20 }, () => limiter.hit(k, rule)));
      expect(verdicts.filter((v) => v.allowed)).toHaveLength(3);
    });
  });
}
