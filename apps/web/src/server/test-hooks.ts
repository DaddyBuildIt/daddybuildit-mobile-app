import "server-only";
import { getConfig } from "./config";
import { getDb } from "./db";

/**
 * The browser-test hook. On only when BB_TEST_HOOKS=1 AND the database is the
 * in-process PGlite (config already turns it off whenever DATABASE_URL is
 * set, and refuses to start with it unless APP_URL is this machine; this
 * checks the database again so a later change to the config cannot open it).
 */
export function testHooksEnabled(): boolean {
  const config = getConfig();
  return config.testHooks && config.db.kind === "pglite" && !process.env.DATABASE_URL;
}

export interface OutboxMessage {
  to: string;
  subject: string;
  text: string;
  kind: string;
  /** The first 6-number code in the message, if any. */
  code: string | null;
}

/**
 * Reads the outbox with the connection's own role. PGlite connects as its
 * superuser, which is why this works; no application role can read the
 * outbox, and with a real database this function is never reached.
 */
export async function latestOutboxMessage(email: string): Promise<OutboxMessage | null> {
  if (!testHooksEnabled()) throw new Error("test hooks are off");
  const db = await getDb();
  const r = await db.query<{ to_email: string; subject: string; body: string; kind: string }>(
    `select to_email, subject, body, kind from app.email_outbox
      where to_email = lower(btrim($1)) order by created_at desc, id desc limit 1`,
    [email],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    to: row.to_email,
    subject: row.subject,
    text: row.body,
    kind: row.kind,
    code: /\b(\d{6})\b/.exec(row.body)?.[1] ?? null,
  };
}
