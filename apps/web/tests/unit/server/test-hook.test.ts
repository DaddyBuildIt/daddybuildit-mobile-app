// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { GET as outbox } from "@/app/api/v1/test/outbox/route";
import { POST as requestCode } from "@/app/api/v1/auth/request-code/route";
import { setConfigForTests } from "@/server/config";
import { call, startServer, stopServer, testConfig } from "./harness";

let db: DbConnection;

beforeAll(async () => {
  db = await startServer();
  await call(requestCode, "/api/v1/auth/request-code", {
    body: { email: "hook.demo@example.com" },
  });
});
afterAll(async () => {
  await stopServer(db);
});
afterEach(() => {
  setConfigForTests(testConfig());
  delete process.env.DATABASE_URL;
});

const read = () => call(outbox, "/api/v1/test/outbox?email=hook.demo@example.com");

describe("the browser-test outbox route", () => {
  it("is a plain 404 when BB_TEST_HOOKS is not set", async () => {
    setConfigForTests(testConfig());
    const res = await read();
    expect(res.status).toBe(404);
    expect(await res.text()).not.toMatch(/\d{6}/);
  });

  it("is a plain 404 when BB_TEST_HOOKS is 0", async () => {
    setConfigForTests(testConfig({ BB_TEST_HOOKS: "0" }));
    expect((await read()).status).toBe(404);
  });

  it("is a plain 404 with a real database, even with BB_TEST_HOOKS=1", async () => {
    setConfigForTests(
      testConfig({
        BB_TEST_HOOKS: "1",
        DATABASE_URL: "postgres://web@db.example.com/benchbook",
        APP_URL: "https://app.example.com",
      }),
    );
    expect((await read()).status).toBe(404);
  });

  it("is a plain 404 if DATABASE_URL is in the environment, whatever the settings say", async () => {
    setConfigForTests(testConfig({ BB_TEST_HOOKS: "1" }));
    process.env.DATABASE_URL = "postgres://web@db.example.com/benchbook";
    expect((await read()).status).toBe(404);
  });

  it("gives the newest message only with BB_TEST_HOOKS=1 on the in-process database", async () => {
    setConfigForTests(testConfig({ BB_TEST_HOOKS: "1" }));
    const res = await read();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.kind).toBe("sign_in_code");
    expect(body.code).toMatch(/^\d{6}$/);
  });
});
