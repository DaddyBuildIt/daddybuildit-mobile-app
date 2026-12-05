import "server-only";
import { withAuth } from "@benchbook/db";
import { getConfig } from "./config";
import { getDb } from "./db";

/**
 * Sending email, behind one small interface. For now the only sender is the
 * outbox: each message is written to the database (app.email_outbox) and
 * nothing leaves this machine. A real sender is wired later, on the owner's
 * word; apps/web/README.md, "The mail outbox and sign-in codes", says what
 * must change then.
 */

export interface Email {
  to: string;
  subject: string;
  text: string;
  /** A short code for what the message is, such as sign_in_code. */
  kind: string;
  /**
   * The part of the message that must never be stored (a sign-in code). A
   * real sender sends it; the outbox keeps it only on this machine's
   * in-process database (see outboxSender).
   */
  secret?: string;
}

export interface EmailSender {
  send(email: Email): Promise<void>;
}

/** What the outbox stores in place of a message's secret when it may not keep it. */
export const SECRET_NOT_KEPT = "[not kept]";

/**
 * Whether the outbox may keep a message's secret: only on the in-process
 * database (PGlite) on this machine, where the outbox is the only way a
 * developer or a browser test can read a sign-in code, and the code is dead
 * 10 minutes later anyway. With a real database (DATABASE_URL) the outbox
 * never holds the code: no one there could use it, so it is never written.
 */
export function outboxKeepsSecrets(driver: "pglite" | "pg"): boolean {
  return driver === "pglite" && getConfig().db.kind === "pglite" && !process.env.DATABASE_URL;
}

/** The message as the outbox stores it: without its secret unless it may keep it. */
export function outboxCopy(email: Email, keepSecret: boolean): Email {
  if (keepSecret || !email.secret) return email;
  const hide = (s: string) => s.replaceAll(email.secret!, SECRET_NOT_KEPT);
  return { ...email, subject: hide(email.subject), text: hide(email.text), secret: undefined };
}

/** Writes each message to the outbox through the database's own function. */
export const outboxSender: EmailSender = {
  async send(email) {
    const db = await getDb();
    const stored = outboxCopy(email, outboxKeepsSecrets(db.driver));
    await withAuth(db, (tx) =>
      tx.query("select app.outbox_add($1, $2, $3, $4)", [
        stored.to,
        stored.subject,
        stored.text,
        stored.kind,
      ]),
    );
  },
};

const KEY = Symbol.for("benchbook.emailSender");
type Holder = { [KEY]?: EmailSender };

function sender(): EmailSender {
  const g = globalThis as Holder;
  if (g[KEY]) return g[KEY];
  switch (getConfig().emailMode) {
    case "outbox":
      return outboxSender;
  }
}

export function sendEmail(email: Email): Promise<void> {
  return sender().send(email);
}

/** Tests only: use this sender (or the configured one again with undefined). */
export function setEmailSenderForTests(s: EmailSender | undefined): void {
  (globalThis as Holder)[KEY] = s;
}

/** How long a code works, in minutes. Matches app.auth_request_code. */
export const CODE_MINUTES = 10;

/** The sign-in email, in plain words. */
export function signInEmail(to: string, code: string): Email {
  return {
    to,
    kind: "sign_in_code",
    secret: code,
    subject: `Your Benchbook code is ${code}`,
    text: [
      `Your code to sign in to Benchbook is ${code}`,
      "",
      `Type it on the sign-in screen. It works for ${CODE_MINUTES} minutes, and only once.`,
      "",
      "If you did not ask to sign in, you can ignore this email. No one can get in without the code.",
    ].join("\n"),
  };
}
