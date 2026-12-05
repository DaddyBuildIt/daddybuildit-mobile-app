import "server-only";
import { withAuth } from "@benchbook/db";
import { getConfig } from "./config";
import { getDb } from "./db";

/**
 * Sending email, behind one small interface. For now the only sender is the
 * outbox: each message is written to the database (app.email_outbox) and
 * nothing leaves this machine. A real sender is wired later, on the owner's
 * word; see docs/DECISIONS.md for what must change about storing sign-in
 * codes then.
 */

export interface Email {
  to: string;
  subject: string;
  text: string;
  /** A short code for what the message is, such as sign_in_code. */
  kind: string;
}

export interface EmailSender {
  send(email: Email): Promise<void>;
}

/** Writes each message to the outbox through the database's own function. */
export const outboxSender: EmailSender = {
  async send(email) {
    const db = await getDb();
    await withAuth(db, (tx) =>
      tx.query("select app.outbox_add($1, $2, $3, $4)", [
        email.to,
        email.subject,
        email.text,
        email.kind,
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
