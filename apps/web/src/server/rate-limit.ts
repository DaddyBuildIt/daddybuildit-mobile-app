import "server-only";
import { getConfig, type Config } from "./config";

/**
 * Rate limits. Routes and the proxy count calls through one small interface,
 * RateLimiter, and never know where the counts are kept. The store is picked
 * by the RATE_LIMIT_STORE setting (STORES below). Today the only store is
 * "memory": counts in this server process. That is right for one server and
 * wrong for more than one, where each server would count on its own and let
 * through up to N times the limit. apps/web/README.md, "Rate limits on more
 * than one server", says what to add then.
 */

export interface Rule {
  /** How many calls are allowed in one window. */
  limit: number;
  /** The window, in milliseconds. */
  windowMs: number;
}

export interface Verdict {
  allowed: boolean;
  /** Whole seconds until the window resets (0 when allowed). */
  retryAfterSeconds: number;
}

/**
 * What every store must do. hit() counts one call against `key` and says
 * whether it is within `rule`: a fixed window of `rule.windowMs` that starts
 * with the first call, `rule.limit` calls allowed in it, and the call after
 * that refused with the whole seconds until the window ends. Counting and
 * checking must be one step (no two servers may both see "one left"). A key
 * holds a client address or an id: never log it.
 */
export interface RateLimiter {
  hit(key: string, rule: Rule): Promise<Verdict>;
}

/** The limits every route gets. Builders do not pick their own numbers. */
export const RULES = {
  /** Sign-in calls (asking for a code, checking a code), per client address. */
  signInPerAddress: { limit: 20, windowMs: 10 * 60_000 },
  /** Any other call made without signing in, per client address. */
  publicPerAddress: { limit: 60, windowMs: 60_000 },
  /** A customer approving a quote, per client address. Tight: a person approves once. */
  approvePerAddress: { limit: 10, windowMs: 10 * 60_000 },
  /** Opening a customer's quote page (/q/...), per client address. */
  quotePagePerAddress: { limit: 60, windowMs: 60_000 },
  /** Any signed-in call, per person. */
  perUser: { limit: 120, windowMs: 60_000 },
  /** Any signed-in call, per shop (everyone in it together). */
  perShop: { limit: 300, windowMs: 60_000 },
} as const satisfies Record<string, Rule>;

/** A fixed-window counter in this process's memory. */
export class MemoryRateLimiter implements RateLimiter {
  #windows = new Map<string, { count: number; resetAt: number }>();
  #now: () => number;
  #maxKeys: number;

  constructor(options: { now?: () => number; maxKeys?: number } = {}) {
    this.#now = options.now ?? Date.now;
    this.#maxKeys = options.maxKeys ?? 50_000;
  }

  async hit(key: string, rule: Rule): Promise<Verdict> {
    const now = this.#now();
    let w = this.#windows.get(key);
    if (!w || w.resetAt <= now) {
      if (this.#windows.size >= this.#maxKeys) this.#prune(now);
      w = { count: 0, resetAt: now + rule.windowMs };
      this.#windows.set(key, w);
    }
    w.count += 1;
    if (w.count <= rule.limit) return { allowed: true, retryAfterSeconds: 0 };
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((w.resetAt - now) / 1000)) };
  }

  #prune(now: number) {
    for (const [k, w] of this.#windows) if (w.resetAt <= now) this.#windows.delete(k);
    // Still full of live windows: drop the oldest rather than grow without end.
    while (this.#windows.size >= this.#maxKeys) {
      const first = this.#windows.keys().next().value;
      if (first === undefined) break;
      this.#windows.delete(first);
    }
  }
}

/**
 * Every store a setting can name. A shared store (Postgres or Redis) is added
 * here, with the same name added to RATE_LIMIT_STORE in config.ts, and must
 * pass the same contract tests (tests/unit/rate-limiter-contract.ts).
 */
export const STORES: Record<Config["rateLimitStore"], () => RateLimiter> = {
  memory: () => new MemoryRateLimiter(),
};

const KEY = Symbol.for("benchbook.rateLimiter");
type Holder = { [KEY]?: RateLimiter };

/** The limiter of this server process, from the store the settings name. */
export function getRateLimiter(): RateLimiter {
  const g = globalThis as Holder;
  return (g[KEY] ??= STORES[getConfig().rateLimitStore]());
}

/** Tests only: use this limiter (or a fresh one with undefined). */
export function setRateLimiterForTests(limiter: RateLimiter | undefined): void {
  (globalThis as Holder)[KEY] = limiter;
}

/** A rule with the local-test multiplier applied (always 1 with a real database). */
export function scaled(rule: Rule): Rule {
  const scale = getConfig().rateLimitScale;
  return { limit: rule.limit * scale, windowMs: rule.windowMs };
}
