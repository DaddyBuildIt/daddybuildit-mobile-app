// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { POST as requestCode } from "@/app/api/v1/auth/request-code/route";
import { setConfigForTests } from "@/server/config";
import { outboxCopy, outboxKeepsSecrets, SECRET_NOT_KEPT, signInEmail } from "@/server/email";
import { call, latestCode, ON_REAL_SERVER, startServer, stopServer, testConfig } from "./harness";

let db: DbConnection;

beforeAll(async () => {
  db = await startServer();
});
afterAll(async () => {
  await stopServer(db);
});
afterEach(() => {
  setConfigForTests(testConfig());
  delete process.env.DATABASE_URL;
});

describe("what the mail outbox keeps of a sign-in code", () => {
  it("takes the code out of the subject and the body when it may not keep it", () => {
    const mail = signInEmail("someone.demo@example.com", "123456");
    expect(mail.subject).toContain("123456");
    const stored = outboxCopy(mail, false);
    expect(stored.subject).toBe(`Your Benchbook code is ${SECRET_NOT_KEPT}`);
    expect(stored.text).not.toContain("123456");
    expect(stored.text).toContain(`Your code to sign in to Benchbook is ${SECRET_NOT_KEPT}`);
    expect(stored.text).toMatch(/works for 10 minutes/);
    expect(stored.secret).toBeUndefined();
    // The message the sender got is not changed.
    expect(mail.text).toContain("123456");
    expect(outboxCopy(mail, true)).toBe(mail);
  });

  it("keeps it only on this machine's in-process database", () => {
    setConfigForTests(testConfig());
    expect(outboxKeepsSecrets("pglite")).toBe(true);
    // The connection is a real server: never.
    expect(outboxKeepsSecrets("pg")).toBe(false);
    // The settings name a real database: never.
    setConfigForTests(
      testConfig({
        DATABASE_URL: "postgres://web@db.example.com/benchbook",
        APP_URL: "https://app.example.com",
      }),
    );
    expect(outboxKeepsSecrets("pglite")).toBe(false);
    // DATABASE_URL is in the environment, whatever the settings say: never.
    setConfigForTests(testConfig());
    process.env.DATABASE_URL = "postgres://web@db.example.com/benchbook";
    expect(outboxKeepsSecrets("pglite")).toBe(false);
  });

  it("writes the code to the outbox only where it may keep it", async () => {
    const email = "outbox.demo@example.com";
    const res = await call(requestCode, "/api/v1/auth/request-code", {
      body: { email },
      headers: { "x-forwarded-for": "203.0.113.90" },
    });
    expect(res.status).toBe(200);
    const code = await latestCode(db, email);
    const row = (
      await db.query<{ subject: string; body: string }>(
        "select subject, body from app.email_outbox where to_email = $1",
        [email],
      )
    ).rows[0]!;
    if (ON_REAL_SERVER) {
      expect(row.subject).not.toContain(code);
      expect(row.body).not.toContain(code);
      expect(row.body).toContain(SECRET_NOT_KEPT);
    } else {
      expect(row.body).toContain(code);
    }
  });
});
