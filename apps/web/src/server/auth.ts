import "server-only";
import { withAuth } from "@benchbook/db";
import { sessionCookieName } from "@/lib/session-cookie";
import { getConfig } from "./config";
import { generateCode, keyedHash, newSessionToken } from "./crypto";
import { getDb } from "./db";
import { CODE_MINUTES, sendEmail, signInEmail } from "./email";

/**
 * Sign-in by emailed one-time code. Every call goes through the database's
 * auth_* functions as bb_auth; only keyed hashes of codes and tokens are
 * passed. Nothing here logs a code, a token or an email address.
 */

/** How long a session lasts. Matches app.auth_verify_code (30 days, no sliding renewal). */
export const SESSION_DAYS = 30;

const codeHash = (code: string) => keyedHash(getConfig().sessionSecret, "code", code);
export const sessionHash = (token: string) =>
  keyedHash(getConfig().sessionSecret, "session", token);

export type RequestCodeResult = "sent" | "too_many" | "invalid_email";

/**
 * Makes a new code for the address and emails it. "too_many" (5 codes an
 * hour for one address, or 20 wrong tries on its codes in the last 24 hours;
 * see migration 0011) sends nothing; the route answers it exactly like
 * "sent", so no one can learn anything about an address.
 */
export async function requestCode(email: string): Promise<RequestCodeResult> {
  const code = generateCode();
  const db = await getDb();
  const status = await withAuth(db, async (tx) => {
    const r = await tx.query<{ s: string }>("select app.auth_request_code($1, $2) as s", [
      email,
      codeHash(code),
    ]);
    return r.rows[0]?.s;
  });
  if (status === "sent") {
    await sendEmail(signInEmail(email.trim().toLowerCase(), code));
    return "sent";
  }
  if (status === "too_many" || status === "invalid_email") return status;
  throw new Error("auth_request_code gave an unexpected answer");
}

/**
 * The one answer to every code that does not work, whatever the reason (wrong,
 * run out, locked after 5 wrong tries, or never asked for). Telling them apart
 * would tell an outsider that someone asked for a code for that address.
 */
export const WRONG_CODE_MESSAGE = `That code did not work. Check the newest email. A code stops working after ${CODE_MINUTES} minutes, or after 5 wrong tries. Then ask for a new one.`;

/**
 * What the database said. The route answers every status but "ok" the same
 * way (WRONG_CODE_MESSAGE); the detail is kept here for tests and for the
 * database's own lockout.
 */
export type VerifyResult =
  | { status: "ok"; token: string; userId: string; expiresAt: Date; hasShop: boolean }
  | { status: "invalid"; attemptsLeft: number }
  | { status: "expired" }
  | { status: "locked" };

/** Checks a code. On "ok" a new session is open and `token` goes in the cookie. */
export async function verifyCode(
  email: string,
  code: string,
  userAgent: string | null,
): Promise<VerifyResult> {
  // A fresh token on every sign-in, so an old cookie never becomes signed in.
  const token = newSessionToken();
  const db = await getDb();
  const row = await withAuth(db, async (tx) => {
    const r = await tx.query<{
      status: string;
      user_id: string | null;
      session_expires_at: Date | null;
      has_shop: boolean | null;
      attempts_left: number;
    }>("select * from app.auth_verify_code($1, $2, $3, $4)", [
      email,
      codeHash(code),
      sessionHash(token),
      userAgent ? userAgent.slice(0, 500) : null,
    ]);
    return r.rows[0];
  });
  switch (row?.status) {
    case "ok":
      return {
        status: "ok",
        token,
        userId: row.user_id!,
        expiresAt: row.session_expires_at!,
        hasShop: row.has_shop === true,
      };
    case "invalid":
      return { status: "invalid", attemptsLeft: row.attempts_left };
    case "expired":
      return { status: "expired" };
    case "locked":
      return { status: "locked" };
    default:
      throw new Error("auth_verify_code gave an unexpected answer");
  }
}

export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
  sessionExpiresAt: Date;
}

/** The person signed in with this cookie token, or null for a missing, wrong or expired one. */
export async function userFromToken(token: string | undefined): Promise<SessionUser | null> {
  if (!token || token.length > 200) return null;
  const db = await getDb();
  const row = await withAuth(db, async (tx) => {
    const r = await tx.query<{
      user_id: string;
      email: string;
      name: string | null;
      expires_at: Date;
    }>("select user_id, email, name, expires_at from app.auth_session_by_token_hash($1)", [
      sessionHash(token),
    ]);
    return r.rows[0];
  });
  if (!row) return null;
  return { id: row.user_id, email: row.email, name: row.name, sessionExpiresAt: row.expires_at };
}

/** Ends the session in the database. True when there was one. */
export async function signOut(token: string | undefined): Promise<boolean> {
  if (!token || token.length > 200) return false;
  const db = await getDb();
  return withAuth(db, async (tx) => {
    const r = await tx.query<{ ok: boolean }>("select app.auth_sign_out($1) as ok", [
      sessionHash(token),
    ]);
    return r.rows[0]?.ok === true;
  });
}

/**
 * Makes the person's first shop (they become its owner). Safe to repeat: if
 * they already have a shop, its id comes back and nothing is made.
 */
export async function createFirstShop(
  token: string,
  input: { shopName: string; yourName: string; timeZone: string },
): Promise<string> {
  const db = await getDb();
  return withAuth(db, async (tx) => {
    const r = await tx.query<{ id: string }>(
      "select app.auth_create_first_shop($1, $2, $3, $4) as id",
      [sessionHash(token), input.shopName, input.timeZone, input.yourName],
    );
    return r.rows[0]!.id;
  });
}

// ---------------------------------------------------------------------------
// The cookie
// ---------------------------------------------------------------------------

export function cookieName(): string {
  return sessionCookieName(getConfig().secureCookies);
}

/**
 * The Set-Cookie value for a new session: HttpOnly (no script can read it),
 * SameSite=Lax (not sent on cross-site posts), Path=/, no Domain (this host
 * only), and Secure with the __Host- name whenever APP_URL is https. It ends
 * when the database session ends.
 */
export function sessionCookie(token: string, expiresAt: Date, now = new Date()): string {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000));
  const parts = [
    `${cookieName()}=${token}`,
    "Path=/",
    `Max-Age=${maxAge}`,
    `Expires=${expiresAt.toUTCString()}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (getConfig().secureCookies) parts.push("Secure");
  return parts.join("; ");
}

/** The Set-Cookie value that removes the session cookie. */
export function clearedSessionCookie(): string {
  const parts = [
    `${cookieName()}=`,
    "Path=/",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (getConfig().secureCookies) parts.push("Secure");
  return parts.join("; ");
}
