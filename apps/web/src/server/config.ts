import "server-only";
import path from "node:path";
import { z } from "zod";

/**
 * The server's settings, read once from the environment and checked with Zod.
 * A bad or missing setting stops the server with a clear message (see
 * src/instrumentation.ts), instead of failing on some later request.
 *
 * Names only are listed in the repository's .env.example.
 */

/** Used only on the in-process database (PGlite), never with a real one. */
export const DEV_SESSION_SECRET = "development-only-session-secret-never-use-for-real";

const DEV_APP_URL = "http://127.0.0.1:3200";

export interface Config {
  /** Keys every code and session token hash. At least 32 characters. */
  sessionSecret: string;
  /** Where the database is: in-process PGlite in a folder, or a real Postgres. */
  db: { kind: "pglite"; dataDir: string } | { kind: "pg"; url: string };
  /** Where uploaded files (receipt photos) are kept on disk: a folder next to the database folder. */
  filesDir: string;
  /** The public address of the app (origin only, no trailing slash). */
  appUrl: string;
  /** True when appUrl is https: the session cookie is then Secure and named __Host-. */
  secureCookies: boolean;
  /** How mail goes out. Only "outbox" (written to the database) exists for now. */
  emailMode: "outbox";
  /** The browser-test route that reads the outbox. Only ever on with PGlite. */
  testHooks: boolean;
  /** Multiplies every rate limit. Above 1 only for local browser tests on PGlite. */
  rateLimitScale: number;
  /**
   * Where rate limits are counted. Only "memory" (this server process) exists
   * for now; a shared store is added in src/server/rate-limit.ts and named here
   * before the app runs on more than one server.
   */
  rateLimitStore: "memory";
  production: boolean;
  /** The plan and its limit (see src/server/plan.ts). The owner can change all three. */
  plan: PlanSettings;
}

/** The three plan settings, read in one place. */
export interface PlanSettings {
  /** The monthly price, in whole cents. Default 3900 ($39.00). */
  priceCents: number;
  /** How many closed jobs are free. Default 3. */
  freeClosedJobs: number;
  /** When false (the default) nothing is ever refused; the Plan screen only shows where the shop stands. */
  enforced: boolean;
}

export const DEFAULT_PLAN_SETTINGS: PlanSettings = {
  priceCents: 3900,
  freeClosedJobs: 3,
  enforced: false,
};

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

const Env = z.object({
  NODE_ENV: z.string().optional(),
  SESSION_SECRET: z.string().optional(),
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\//, "DATABASE_URL must start with postgres:// or postgresql://")
    .optional(),
  BB_DATA_DIR: z.string().min(1).optional(),
  BB_FILES_DIR: z.string().min(1).optional(),
  APP_URL: z
    .url({ protocol: /^https?$/, error: "APP_URL must be an http or https address" })
    .optional(),
  EMAIL_MODE: z.enum(["outbox"], { error: "EMAIL_MODE can only be outbox for now" }).optional(),
  BB_TEST_HOOKS: z.enum(["0", "1"], { error: "BB_TEST_HOOKS must be 0 or 1" }).optional(),
  RATE_LIMIT_SCALE: z.coerce.number().int().min(1).max(1000).optional(),
  BB_PLAN_PRICE_CENTS: z.coerce
    .number({ error: "BB_PLAN_PRICE_CENTS must be a whole number of cents" })
    .int({ error: "BB_PLAN_PRICE_CENTS must be a whole number of cents" })
    .min(100, { error: "BB_PLAN_PRICE_CENTS must be at least 100 (one dollar)" })
    .max(1_000_000, { error: "BB_PLAN_PRICE_CENTS must be at most 1000000 ($10,000)" })
    .optional(),
  BB_FREE_CLOSED_JOBS: z.coerce
    .number({ error: "BB_FREE_CLOSED_JOBS must be a whole number" })
    .int({ error: "BB_FREE_CLOSED_JOBS must be a whole number" })
    .min(0, { error: "BB_FREE_CLOSED_JOBS must be 0 or more" })
    .max(1000, { error: "BB_FREE_CLOSED_JOBS must be at most 1000" })
    .optional(),
  BB_PLAN_LIMIT_ENFORCED: z
    .enum(["0", "1"], { error: "BB_PLAN_LIMIT_ENFORCED must be 0 or 1" })
    .optional(),
  RATE_LIMIT_STORE: z
    .enum(["memory"], { error: "RATE_LIMIT_STORE can only be memory for now" })
    .optional(),
});

export class ConfigError extends Error {
  constructor(problems: string[]) {
    super(`Benchbook cannot start. Fix these settings:\n- ${problems.join("\n- ")}`);
    this.name = "ConfigError";
  }
}

/** Reads settings from `env`. Pure, so tests can give it any environment. Throws ConfigError. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  // Treat empty strings as not set, the way a shell `FOO=` usually means.
  const clean = Object.fromEntries(
    Object.entries(env).filter(([, v]) => v !== undefined && v !== ""),
  );
  const parsed = Env.safeParse(clean);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const e = parsed.data;
  const problems: string[] = [];
  const production = e.NODE_ENV === "production";
  const realDb = e.DATABASE_URL !== undefined;
  const testHooks = e.BB_TEST_HOOKS === "1" && !realDb;

  // SESSION_SECRET: required with a real database and in production mode,
  // the browser tests included (they set their own made-up value).
  const secretRequired = realDb || production;
  let sessionSecret = e.SESSION_SECRET;
  if (sessionSecret === undefined) {
    if (secretRequired) problems.push("SESSION_SECRET is required (at least 32 characters)");
    sessionSecret = DEV_SESSION_SECRET;
  } else if (sessionSecret.length < 32) {
    problems.push("SESSION_SECRET must be at least 32 characters");
  } else if (secretRequired && sessionSecret === DEV_SESSION_SECRET) {
    problems.push("SESSION_SECRET must not be the development value");
  }

  // APP_URL: required in production mode, the browser tests included, so a
  // hosted copy can never fall back to this machine's address by mistake.
  let appUrl = DEV_APP_URL;
  if (e.APP_URL) {
    appUrl = new URL(e.APP_URL).origin;
  } else if (production) {
    problems.push("APP_URL is required in production (for example https://app.example.com)");
  }
  const url = new URL(appUrl);
  const secureCookies = url.protocol === "https:";
  const onThisMachine = LOOPBACK.has(url.hostname);
  if (!secureCookies && (production || realDb) && !onThisMachine) {
    problems.push("APP_URL must be https, except on this machine (127.0.0.1 or localhost)");
  }

  // The two browser-test switches would show everyone's sign-in codes and lift
  // the rate limits, so they work only when the app's address is this machine.
  if (testHooks && !onThisMachine) {
    problems.push(
      "BB_TEST_HOOKS is only for the browser tests on this machine: APP_URL must be 127.0.0.1 or localhost",
    );
  }
  const scaled = e.RATE_LIMIT_SCALE !== undefined && e.RATE_LIMIT_SCALE > 1;
  if (scaled && realDb) {
    problems.push("RATE_LIMIT_SCALE is only for local tests and cannot be used with DATABASE_URL");
  } else if (scaled && !onThisMachine) {
    problems.push(
      "RATE_LIMIT_SCALE is only for the browser tests on this machine: APP_URL must be 127.0.0.1 or localhost",
    );
  }

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    sessionSecret,
    db: realDb
      ? { kind: "pg", url: e.DATABASE_URL! }
      : { kind: "pglite", dataDir: e.BB_DATA_DIR ?? ".data/pglite" },
    filesDir: e.BB_FILES_DIR ?? path.join(path.dirname(e.BB_DATA_DIR ?? ".data/pglite"), "files"),
    appUrl: url.origin,
    secureCookies,
    emailMode: e.EMAIL_MODE ?? "outbox",
    testHooks,
    rateLimitScale: realDb ? 1 : (e.RATE_LIMIT_SCALE ?? 1),
    rateLimitStore: e.RATE_LIMIT_STORE ?? "memory",
    production,
    plan: {
      priceCents: e.BB_PLAN_PRICE_CENTS ?? DEFAULT_PLAN_SETTINGS.priceCents,
      freeClosedJobs: e.BB_FREE_CLOSED_JOBS ?? DEFAULT_PLAN_SETTINGS.freeClosedJobs,
      enforced: e.BB_PLAN_LIMIT_ENFORCED === "1",
    },
  };
}

const KEY = Symbol.for("benchbook.config");
type Holder = { [KEY]?: Config };

/** The settings of this server process, read on first use. */
export function getConfig(): Config {
  const g = globalThis as Holder;
  return (g[KEY] ??= loadConfig(process.env));
}

/** Tests only: replace the settings (or clear them with undefined). */
export function setConfigForTests(config: Config | undefined): void {
  (globalThis as Holder)[KEY] = config;
}
