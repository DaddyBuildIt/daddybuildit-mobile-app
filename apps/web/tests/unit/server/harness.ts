import { randomBytes } from "node:crypto";
import { createPgDb, createPgliteDb, migrate, type DbConnection } from "@benchbook/db";
import { loadConfig, setConfigForTests, type Config } from "@/server/config";
import { setDbForTests } from "@/server/db";
import { outboxSender, setEmailSenderForTests, type Email } from "@/server/email";
import { MemoryRateLimiter, setRateLimiterForTests } from "@/server/rate-limit";
import { POST as requestCodeRoute } from "@/app/api/v1/auth/request-code/route";
import { POST as verifyCodeRoute } from "@/app/api/v1/auth/verify-code/route";

/**
 * A server with an in-memory database, for tests that call route handlers
 * directly with a Request. No network, no files.
 *
 * With BB_TEST_PG_URL set (a throwaway Postgres server on this machine, see
 * packages/db/README.md), each test file gets its own database there instead,
 * and the routes run the way production will: through a login that is only a
 * member of the three app roles. The connection `startServer` returns is the
 * administrator's, for setting up and looking at rows.
 */

export const APP_URL = "http://127.0.0.1:3200";
export const TEST_SECRET = "unit-test-session-secret-0123456789abcdef";

export function testConfig(env: Record<string, string> = {}): Config {
  return loadConfig({ NODE_ENV: "test", SESSION_SECRET: TEST_SECRET, APP_URL, ...env });
}

const REAL_SERVER_URL = process.env.BB_TEST_PG_URL || undefined;
/** True when the routes under test run on a real Postgres server, not PGlite. */
export const ON_REAL_SERVER = REAL_SERVER_URL !== undefined;
/** The web app's kind of login on the throwaway server: no table rights of its own. */
const WEB_LOGIN = "bb_web_test";

function databaseUrl(serverUrl: string, database: string, user?: string): string {
  const url = new URL(serverUrl);
  url.pathname = `/${database}`;
  if (user) {
    url.username = user;
    url.password = "";
  }
  return url.toString();
}

async function onServer(serverUrl: string, sql: string): Promise<void> {
  const admin = createPgDb(serverUrl, { max: 1 });
  try {
    await admin.exec(sql);
  } finally {
    await admin.close();
  }
}

/**
 * Drops a test database once its connections have gone. A closed pool's
 * connections take a moment to leave the server, so this waits and tries
 * again instead of forcing them off (which reaches the closing sockets as an
 * error nobody is listening for).
 */
async function dropDatabase(serverUrl: string, database: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await onServer(serverUrl, `drop database if exists ${database}`);
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== "55006" || attempt >= 40) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

/** What to close, and drop, when a test file's server stops. */
const cleanups = new WeakMap<DbConnection, () => Promise<void>>();

async function realDatabases(serverUrl: string): Promise<{ db: DbConnection; app: DbConnection }> {
  const database = `bb_webtest_${randomBytes(8).toString("hex")}`;
  await onServer(serverUrl, `create database ${database}`);
  const db = createPgDb(databaseUrl(serverUrl, database), { max: 4 });
  await migrate(db);
  await db.exec(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = '${WEB_LOGIN}') then
        create role ${WEB_LOGIN} login noinherit;
      end if;
    end $$;
    grant bb_app, bb_public, bb_auth to ${WEB_LOGIN};
  `);
  const app = createPgDb(databaseUrl(serverUrl, database, WEB_LOGIN), { max: 8 });
  cleanups.set(db, async () => {
    await app.close();
    await db.close();
    await dropDatabase(serverUrl, database);
  });
  return { db, app };
}

export async function startServer(env: Record<string, string> = {}): Promise<DbConnection> {
  let db: DbConnection;
  let app: DbConnection;
  if (REAL_SERVER_URL) {
    ({ db, app } = await realDatabases(REAL_SERVER_URL));
  } else {
    db = await createPgliteDb();
    await migrate(db);
    app = db;
  }
  setConfigForTests(testConfig(env));
  setDbForTests(app);
  setRateLimiterForTests(new MemoryRateLimiter());
  sentMail.clear();
  setEmailSenderForTests(recordingSender);
  return db;
}

/**
 * Every message the routes send in these tests, newest last per address, as
 * the sender got it (with its code). The real outbox is written too, as
 * always; on a real Postgres server it does not keep the code, so tests read
 * codes from here.
 */
const sentMail = new Map<string, Email[]>();

const recordingSender = {
  async send(email: Email) {
    const list = sentMail.get(email.to) ?? [];
    list.push(email);
    sentMail.set(email.to, list);
    await outboxSender.send(email);
  },
};

export async function stopServer(db: DbConnection): Promise<void> {
  setDbForTests(undefined);
  setConfigForTests(undefined);
  setRateLimiterForTests(undefined);
  const cleanup = cleanups.get(db);
  if (cleanup) await cleanup();
  else await db.close();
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
  /** Raw bytes (a photo), sent as is. */
  bytes?: Uint8Array;
  token?: string;
  headers?: Record<string, string>;
  params?: Record<string, string>;
  /** Leave out the same-origin headers a browser would send. */
  bare?: boolean;
}

/** Builds the Request a browser on our own page would send, and calls the handler. */
export function call(handler: Handler, path: string, options: CallOptions = {}) {
  const method =
    options.method ??
    (options.body !== undefined || options.rawBody || options.bytes ? "POST" : "GET");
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
      : (options.bytes ??
        options.rawBody ??
        (options.body === undefined ? undefined : JSON.stringify(options.body)));
  const req = new Request(`${APP_URL}${path}`, {
    method,
    headers,
    body: body as BodyInit | undefined,
  });
  return handler(req, { params: Promise.resolve(options.params ?? {}) });
}

/** The newest code emailed to an address, as the sender got it. */
export async function latestCode(_db: DbConnection, email: string): Promise<string> {
  const newest = sentMail.get(email.toLowerCase())?.at(-1);
  const code = /\b(\d{6})\b/.exec(newest?.text ?? "")?.[1];
  if (!code) throw new Error(`no code was emailed to ${email}`);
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
