import type { Db } from "./db";

/** The database roles. bb_owner is never used by the app. */
export const ROLES = {
  owner: "bb_owner",
  app: "bb_app",
  public: "bb_public",
  auth: "bb_auth",
} as const;

export type AppRole = (typeof ROLES)["app" | "public" | "auth"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function runAs<T>(
  db: Db,
  role: AppRole,
  userId: string,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return db.tx(async (tx) => {
    const before = await tx.query<{ role: string; user_id: string }>(
      "select current_setting('role') as role, coalesce(current_setting('app.user_id', true), '') as user_id",
    );
    const prev = before.rows[0] ?? { role: "none", user_id: "" };
    await tx.query("select set_config('app.user_id', $1, true)", [userId]);
    // The role name is one of three constants, never input.
    await tx.exec(`set local role ${role}`);
    const result = await fn(tx);
    // Back to what it was, for when this ran inside an outer transaction.
    await tx.query("select set_config('role', $1, true), set_config('app.user_id', $2, true)", [
      prev.role,
      prev.user_id,
    ]);
    return result;
  });
}

/**
 * Runs `fn` as a signed-in request: one transaction in which app.user_id is
 * the given user and the role is bb_app, so row security shows only the rows
 * of that user's shops. Get the user id from app.auth_session_by_token_hash,
 * never from what the client says.
 */
export function withUser<T>(db: Db, userId: string, fn: (tx: Db) => Promise<T>): Promise<T> {
  if (!UUID.test(userId)) throw new TypeError("withUser needs a user id (uuid)");
  return runAs(db, ROLES.app, userId.toLowerCase(), fn);
}

/** Runs `fn` as the customer's quote page (bb_public): only the two public functions work. */
export function withPublic<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  return runAs(db, ROLES.public, "", fn);
}

/** Runs `fn` as sign-in before a session exists (bb_auth): only the auth_* functions and outbox_add work. */
export function withAuth<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  return runAs(db, ROLES.auth, "", fn);
}
