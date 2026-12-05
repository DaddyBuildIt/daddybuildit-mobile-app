// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ConfigError, DEV_SESSION_SECRET, loadConfig } from "@/server/config";

const GOOD = "a-long-random-secret-for-tests-0123456789";
const PG = "postgres://web@db.example.com:5432/benchbook";

describe("settings", () => {
  it("on this machine with no settings: PGlite in .data/pglite and a development secret", () => {
    const c = loadConfig({ NODE_ENV: "development" });
    expect(c.db).toEqual({ kind: "pglite", dataDir: ".data/pglite" });
    expect(c.sessionSecret).toBe(DEV_SESSION_SECRET);
    expect(c.appUrl).toBe("http://127.0.0.1:3200");
    expect(c.secureCookies).toBe(false);
    expect(c.emailMode).toBe("outbox");
    expect(c.rateLimitStore).toBe("memory");
    expect(c.testHooks).toBe(false);
  });

  it("refuses a real database without SESSION_SECRET", () => {
    expect(() => loadConfig({ DATABASE_URL: PG, APP_URL: "https://app.example.com" })).toThrow(
      /SESSION_SECRET is required/,
    );
  });

  it("refuses a short SESSION_SECRET, wherever it runs", () => {
    expect(() => loadConfig({ SESSION_SECRET: "too-short" })).toThrow(/at least 32/);
    expect(() =>
      loadConfig({
        SESSION_SECRET: "x".repeat(31),
        DATABASE_URL: PG,
        APP_URL: "https://a.example.com",
      }),
    ).toThrow(/at least 32/);
  });

  it("refuses the development secret with a real database", () => {
    expect(() =>
      loadConfig({
        SESSION_SECRET: DEV_SESSION_SECRET,
        DATABASE_URL: PG,
        APP_URL: "https://a.example.com",
      }),
    ).toThrow(/development value/);
  });

  it("refuses production mode without SESSION_SECRET or APP_URL", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(ConfigError);
    expect(() => loadConfig({ NODE_ENV: "production", APP_URL: "https://a.example.com" })).toThrow(
      /SESSION_SECRET/,
    );
    expect(() => loadConfig({ NODE_ENV: "production", SESSION_SECRET: GOOD })).toThrow(/APP_URL/);
  });

  it("allows production mode for the local browser tests (test hooks on PGlite)", () => {
    const c = loadConfig({ NODE_ENV: "production", BB_TEST_HOOKS: "1", SESSION_SECRET: GOOD });
    expect(c.testHooks).toBe(true);
    expect(c.production).toBe(true);
  });

  it("never turns test hooks on with a real database", () => {
    const c = loadConfig({
      BB_TEST_HOOKS: "1",
      DATABASE_URL: PG,
      SESSION_SECRET: GOOD,
      APP_URL: "https://a.example.com",
    });
    expect(c.testHooks).toBe(false);
    expect(c.db).toEqual({ kind: "pg", url: PG });
  });

  it("makes cookies Secure whenever APP_URL is https", () => {
    const c = loadConfig({ APP_URL: "https://app.example.com/some/path", SESSION_SECRET: GOOD });
    expect(c.secureCookies).toBe(true);
    expect(c.appUrl).toBe("https://app.example.com");
  });

  it("refuses plain http in production except on this machine", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        SESSION_SECRET: GOOD,
        APP_URL: "http://app.example.com",
      }),
    ).toThrow(/must be https/);
    expect(
      loadConfig({ NODE_ENV: "production", SESSION_SECRET: GOOD, APP_URL: "http://127.0.0.1:3200" })
        .secureCookies,
    ).toBe(false);
  });

  it("refuses unknown values", () => {
    expect(() => loadConfig({ EMAIL_MODE: "smtp" })).toThrow(/EMAIL_MODE/);
    expect(() => loadConfig({ RATE_LIMIT_STORE: "redis" })).toThrow(/RATE_LIMIT_STORE/);
    expect(() => loadConfig({ DATABASE_URL: "mysql://x" })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ APP_URL: "ftp://x.example.com" })).toThrow(/APP_URL/);
  });

  it("allows a larger rate-limit scale only on PGlite", () => {
    expect(loadConfig({ RATE_LIMIT_SCALE: "50" }).rateLimitScale).toBe(50);
    expect(() =>
      loadConfig({
        RATE_LIMIT_SCALE: "50",
        DATABASE_URL: PG,
        SESSION_SECRET: GOOD,
        APP_URL: "https://a.example.com",
      }),
    ).toThrow(/RATE_LIMIT_SCALE/);
  });

  it("never puts a secret in its error message", () => {
    try {
      loadConfig({ SESSION_SECRET: "short-secret-value" });
    } catch (e) {
      expect(String(e)).not.toContain("short-secret-value");
    }
  });
});
