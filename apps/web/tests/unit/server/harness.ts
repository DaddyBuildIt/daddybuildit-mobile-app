import { createPgliteDb, migrate, type DbConnection } from "@benchbook/db";
import { loadConfig, setConfigForTests, type Config } from "@/server/config";
import { setDbForTests } from "@/server/db";
import { setEmailSenderForTests } from "@/server/email";
import { MemoryRateLimiter, setRateLimiterForTests } from "@/server/rate-limit";
import { POST as requestCodeRoute } from "@/app/api/v1/auth/request-code/route";
import { POST as verifyCodeRoute } from "@/app/api/v1/auth/verify-code/route";

/**
 * A server with an in-memory database, for tests that call route handlers
 * directly with a Request. No network, no files.
 */

export const APP_URL = "http://127.0.0.1:3200";
export const TEST_SECRET = "unit-test-session-secret-0123456789abcdef";

export function testConfig(env: Record<string, string> = {}): Config {
  return loadConfig({ NODE_ENV: "test", SESSION_SECRET: TEST_SECRET, APP_URL, ...env });
}

export async function startServer(env: Record<string, string> = {}): Promise<DbConnection> {
  const db = await createPgliteDb();
  await migrate(db);
  setConfigForTests(testConfig(env));
  setDbForTests(db);
  setRateLimiterForTests(new MemoryRateLimiter());
  setEmailSenderForTests(undefined);
  return db;
}

export async function stopServer(db: DbConnection): Promise<void> {
  setDbForTests(undefined);
  setConfigForTests(undefined);
  setRateLimiterForTests(undefined);
  await db.close();
}

type Handler = (
  req: Request,
  ctx: { params: Promise<Record<string, string | string[] | undefined>> },
) => Promise<Response>;

export interface CallOptions {
  method?: string;
  body?: unknown;
  /** A raw body, sent as is. */
  rawBody?: string;
  token?: string;
  headers?: Record<string, string>;
  params?: Record<string, string>;
  /** Leave out the same-origin headers a browser would send. */
  bare?: boolean;
}

/** Builds the Request a browser on our own page would send, and calls the handler. */
export function call(handler: Handler, path: string, options: CallOptions = {}) {
  const method = options.method ?? (options.body !== undefined || options.rawBody ? "POST" : "GET");
  const headers = new Headers(options.headers);
  if (!options.bare) {
    if (!headers.has("sec-fetch-site")) headers.set("sec-fetch-site", "same-origin");
    if (!headers.has("origin")) headers.set("origin", APP_URL);
  }
  if (method !== "GET" && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  if (!headers.has("x-forwarded-for")) headers.set("x-forwarded-for", "203.0.113.10");
  if (options.token) headers.set("cookie", `bb_session=${options.token}`);
  const body =
    method === "GET"
      ? undefined
      : (options.rawBody ??
        (options.body === undefined ? undefined : JSON.stringify(options.body)));
  const req = new Request(`${APP_URL}${path}`, { method, headers, body });
  return handler(req, { params: Promise.resolve(options.params ?? {}) });
}

/** The newest code emailed to an address, read from the outbox (PGlite runs as superuser). */
export async function latestCode(db: DbConnection, email: string): Promise<string> {
  const r = await db.query<{ body: string }>(
    "select body from app.email_outbox where to_email = $1 order by created_at desc, id desc limit 1",
    [email.toLowerCase()],
  );
  const code = /\b(\d{6})\b/.exec(r.rows[0]?.body ?? "")?.[1];
  if (!code) throw new Error(`no code in the outbox for ${email}`);
  return code;
}

/** The token in a Set-Cookie header. */
export function tokenFrom(res: Response): string {
  const cookie = res.headers.get("set-cookie") ?? "";
  const m = /^(?:__Host-)?bb_session=([^;]*)/.exec(cookie);
  if (!m?.[1]) throw new Error("no session cookie was set");
  return m[1];
}

let nextAddress = 1;

/**
 * Signs in through the real routes and returns the session token. Each call
 * comes from its own (documentation-only) address, so tests that sign in
 * often do not run into the per-address limit, which has its own test.
 */
export async function signIn(db: DbConnection, email: string): Promise<string> {
  const headers = { "x-forwarded-for": `198.51.100.${nextAddress++ % 250}` };
  const asked = await call(requestCodeRoute, "/api/v1/auth/request-code", {
    body: { email },
    headers,
  });
  if (asked.status !== 200) throw new Error(`request-code said ${asked.status}`);
  const code = await latestCode(db, email);
  const res = await call(verifyCodeRoute, "/api/v1/auth/verify-code", {
    body: { email, code },
    headers,
  });
  if (res.status !== 200) throw new Error(`verify-code said ${res.status}`);
  return tokenFrom(res);
}
