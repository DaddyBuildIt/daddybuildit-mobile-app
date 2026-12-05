// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as requestCode } from "@/app/api/v1/auth/request-code/route";
import { POST as signOut } from "@/app/api/v1/auth/sign-out/route";
import { POST as verifyCode } from "@/app/api/v1/auth/verify-code/route";
import { GET as me } from "@/app/api/v1/me/route";
import { POST as shops } from "@/app/api/v1/shops/route";
import { setConfigForTests } from "@/server/config";
import { keyedHash } from "@/server/crypto";
import { sessionCookie, WRONG_CODE_MESSAGE } from "@/server/auth";
import {
  call,
  latestCode,
  signIn,
  startServer,
  stopServer,
  testConfig,
  TEST_SECRET,
  tokenFrom,
} from "./harness";

let db: DbConnection;

beforeAll(async () => {
  db = await startServer();
});
afterAll(async () => {
  await stopServer(db);
});

let n = 0;
const fresh = () => `person${++n}.demo@example.com`;

const ask = (email: string, address = "203.0.113.50") =>
  call(requestCode, "/api/v1/auth/request-code", {
    body: { email },
    headers: { "x-forwarded-for": address },
  });

const verify = (email: string, code: string, address = "203.0.113.51") =>
  call(verifyCode, "/api/v1/auth/verify-code", {
    body: { email, code },
    headers: { "x-forwarded-for": address },
  });

const wrongCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

describe("asking for a code", () => {
  it("emails a 6-number code in plain words, stored in the database only as a keyed hash", async () => {
    const email = fresh();
    const res = await ask(email);
    expect(res.status).toBe(200);
    const mail = await db.query<{ subject: string; body: string; kind: string }>(
      "select subject, body, kind from app.email_outbox where to_email = $1",
      [email],
    );
    const message = mail.rows[0]!;
    expect(message.kind).toBe("sign_in_code");
    expect(message.body).toMatch(/works for 10 minutes/);
    expect(message.body).toMatch(/If you did not ask to sign in, you can ignore this email/);
    const code = await latestCode(db, email);
    const stored = await db.query<{ code_hash: string }>(
      "select code_hash from app.login_codes where email = $1",
      [email],
    );
    expect(stored.rows[0]!.code_hash).toBe(keyedHash(TEST_SECRET, "code", code));
    expect(JSON.stringify(stored.rows)).not.toContain(code);
  });

  it("answers exactly the same for a known address, an unknown one, and one asked too often", async () => {
    const known = fresh();
    await signIn(db, known);
    const unknown = fresh();
    const busy = fresh();
    for (let i = 0; i < 5; i++) await ask(busy, `203.0.113.${60 + i}`);

    const answers = await Promise.all([
      ask(known, "203.0.113.70"),
      ask(unknown, "203.0.113.71"),
      ask(busy, "203.0.113.72"), // the sixth this hour: nothing is sent
    ]);
    const shapes = await Promise.all(
      answers.map(async (r) => ({
        status: r.status,
        body: await r.text(),
        type: r.headers.get("content-type"),
        cache: r.headers.get("cache-control"),
        cookie: r.headers.get("set-cookie"),
      })),
    );
    expect(shapes[0]).toEqual(shapes[1]);
    expect(shapes[0]).toEqual(shapes[2]);
    expect(shapes[0]!.status).toBe(200);
    const count = await db.query<{ n: number }>(
      "select count(*)::int as n from app.email_outbox where to_email = $1",
      [busy],
    );
    expect(count.rows[0]!.n).toBe(5);
  });

  it("sends nothing for a day after 20 wrong tries on one address, with the same answer", async () => {
    const guessed = fresh();
    for (let c = 0; c < 4; c++) {
      await ask(guessed, `203.0.113.${110 + c}`);
      const code = await latestCode(db, guessed);
      for (let i = 0; i < 5; i++) await verify(guessed, wrongCode(code), `203.0.113.${120 + c}`);
    }
    // Hours later the hourly limit is clear, but not the day's.
    await db.query(
      "update app.login_codes set created_at = created_at - interval '3 hours' where email = $1",
      [guessed],
    );
    const shape = async (r: Response) => ({ status: r.status, body: await r.text() });
    const capped = await shape(await ask(guessed, "203.0.113.130"));
    expect(capped).toEqual(await shape(await ask(fresh(), "203.0.113.131")));
    const mail = await db.query<{ n: number }>(
      "select count(*)::int as n from app.email_outbox where to_email = $1",
      [guessed],
    );
    expect(mail.rows[0]!.n).toBe(4);
  });

  it("refuses an address that is not an email, next to the field", async () => {
    const res = await ask("not an email");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("invalid");
    expect(body.error.fields.email).toMatch(/does not look like an email address/);
  });

  it("says wait a bit after too many sign-in calls from one address", async () => {
    let last: Response | undefined;
    for (let i = 0; i < 21; i++) last = await ask(fresh(), "203.0.113.99");
    expect(last!.status).toBe(429);
    expect(Number(last!.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await last!.json()).error.message).toMatch(/Wait a bit/);
    // Another address is not affected.
    expect((await ask(fresh(), "203.0.113.98")).status).toBe(200);
  });
});

describe("checking a code", () => {
  it("signs in with the right code: a new session, a cookie with safe flags, and /me knows them", async () => {
    const email = fresh();
    await ask(email);
    const res = await verify(email, await latestCode(db, email));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ signedIn: true, hasShop: false });
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^bb_session=[A-Za-z0-9_-]{43};/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(cookie).not.toMatch(/Domain=/i);
    const maxAge = Number(/Max-Age=(\d+)/.exec(cookie)![1]);
    expect(maxAge).toBeGreaterThan(30 * 86400 - 60);
    expect(maxAge).toBeLessThanOrEqual(30 * 86400);

    const token = tokenFrom(res);
    const stored = await db.query<{ token_hash: string }>(
      "select s.token_hash from app.sessions s join app.users u on u.id = s.user_id where u.email = $1",
      [email],
    );
    expect(stored.rows.map((r) => r.token_hash)).toEqual([
      keyedHash(TEST_SECRET, "session", token),
    ]);

    const who = await call(me, "/api/v1/me", { token });
    expect(who.status).toBe(200);
    expect(await who.json()).toEqual({ user: { email, name: null }, shop: null });
  });

  /** Everything a caller can see of an answer, apart from the time it took. */
  const shape = async (r: Response) => ({
    status: r.status,
    body: await r.text(),
    type: r.headers.get("content-type"),
    cache: r.headers.get("cache-control"),
    cookie: r.headers.get("set-cookie"),
  });

  it("answers a wrong code the same whether or not a code was asked for", async () => {
    const asked = fresh();
    await ask(asked);
    const code = await latestCode(db, asked);
    const never = fresh();
    const known = fresh();
    await signIn(db, known); // has signed in before, no live code now

    const answers = await Promise.all([
      shape(await verify(asked, wrongCode(code), "203.0.113.80")),
      shape(await verify(never, wrongCode(code), "203.0.113.81")),
      shape(await verify(known, wrongCode(code), "203.0.113.82")),
    ]);
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(answers[0]!.status).toBe(400);
    expect(answers[0]!.cookie).toBeNull();
    expect(JSON.parse(answers[0]!.body)).toEqual({
      error: {
        code: "wrong_code",
        message: WRONG_CODE_MESSAGE,
        fields: { code: WRONG_CODE_MESSAGE },
      },
    });
    // The answer never counts tries down.
    expect(WRONG_CODE_MESSAGE).not.toMatch(/\d more|try \d/);
    // The code that was asked for still works after one wrong try.
    expect((await verify(asked, code)).status).toBe(200);
  });

  it("still locks a code after 5 wrong tries, so even the right one fails, with the same answer", async () => {
    const email = fresh();
    await ask(email);
    const code = await latestCode(db, email);
    const reference = await shape(await verify(fresh(), wrongCode(code)));
    for (let i = 0; i < 5; i++) {
      expect(await shape(await verify(email, wrongCode(code)))).toEqual(reference);
    }
    const tries = await db.query<{ attempts: number }>(
      "select attempts from app.login_codes where email = $1 and consumed_at is null",
      [email],
    );
    expect(tries.rows[0]!.attempts).toBe(5);
    // Locked: the right code now fails, and looks exactly like any wrong code.
    expect(await shape(await verify(email, code))).toEqual(reference);
    // A new code works.
    await ask(email);
    expect((await verify(email, await latestCode(db, email))).status).toBe(200);
  });

  it("answers a code that has run out the same as a wrong one", async () => {
    const email = fresh();
    await ask(email);
    const code = await latestCode(db, email);
    await db.query(
      "update app.login_codes set expires_at = now() - interval '1 second' where email = $1",
      [email],
    );
    const reference = await shape(await verify(fresh(), wrongCode(code)));
    expect(await shape(await verify(email, code))).toEqual(reference);
  });

  it("never accepts a used code again", async () => {
    const email = fresh();
    await ask(email);
    const code = await latestCode(db, email);
    expect((await verify(email, code)).status).toBe(200);
    const again = await verify(email, code);
    expect(again.status).toBe(400);
    expect((await again.json()).error.code).toBe("wrong_code");
  });

  it("only accepts the newest code once a new one is asked for", async () => {
    const email = fresh();
    await ask(email);
    const first = await latestCode(db, email);
    await ask(email);
    const second = await latestCode(db, email);
    if (first !== second) expect((await verify(email, first)).status).toBe(400);
    expect((await verify(email, second)).status).toBe(200);
  });

  it("refuses a code that is not 6 numbers before touching the database", async () => {
    const res = await verify(fresh(), "12ab");
    expect(res.status).toBe(400);
    expect((await res.json()).error.fields.code).toBe(
      "The code is 6 numbers. Check it and try again.",
    );
  });

  it("gives a fresh token on every sign-in", async () => {
    const email = fresh();
    const one = await signIn(db, email);
    const two = await signIn(db, email);
    expect(one).not.toBe(two);
    expect((await call(me, "/api/v1/me", { token: one })).status).toBe(200);
    expect((await call(me, "/api/v1/me", { token: two })).status).toBe(200);
  });
});

describe("sessions", () => {
  it("sign-out deletes the session in the database, so the old cookie never works again", async () => {
    const email = fresh();
    const token = await signIn(db, email);
    const res = await call(signOut, "/api/v1/auth/sign-out", { body: {}, token });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/^bb_session=; Path=\/; Max-Age=0;/);
    const left = await db.query<{ n: number }>(
      "select count(*)::int as n from app.sessions where token_hash = $1",
      [keyedHash(TEST_SECRET, "session", token)],
    );
    expect(left.rows[0]!.n).toBe(0);
    const who = await call(me, "/api/v1/me", { token });
    expect(who.status).toBe(401);
    expect(await who.json()).toEqual({
      error: { code: "signed_out", message: "Please sign in again." },
    });
  });

  it("sign-out when already signed out is fine", async () => {
    const res = await call(signOut, "/api/v1/auth/sign-out", { body: {} });
    expect(res.status).toBe(200);
  });

  it("refuses an expired session", async () => {
    const email = fresh();
    const token = await signIn(db, email);
    await db.query(
      "update app.sessions set expires_at = now() - interval '1 second' where token_hash = $1",
      [keyedHash(TEST_SECRET, "session", token)],
    );
    expect((await call(me, "/api/v1/me", { token })).status).toBe(401);
  });

  it("refuses a made-up or missing token", async () => {
    expect((await call(me, "/api/v1/me", { token: "x".repeat(43) })).status).toBe(401);
    expect((await call(me, "/api/v1/me")).status).toBe(401);
  });

  it("a token signed with another secret does not work", async () => {
    const token = await signIn(db, fresh());
    setConfigForTests(testConfig({ SESSION_SECRET: "a-completely-different-secret-0123456789" }));
    try {
      expect((await call(me, "/api/v1/me", { token })).status).toBe(401);
    } finally {
      setConfigForTests(testConfig());
    }
  });
});

describe("the session cookie on https", () => {
  it("is named __Host- and is Secure whenever APP_URL is https", () => {
    setConfigForTests(testConfig({ APP_URL: "https://app.example.com" }));
    try {
      const cookie = sessionCookie("t".repeat(43), new Date(Date.now() + 30 * 86400_000));
      expect(cookie).toMatch(
        /^__Host-bb_session=t{43}; Path=\/; Max-Age=\d+; Expires=.+; HttpOnly; SameSite=Lax; Secure$/,
      );
    } finally {
      setConfigForTests(testConfig());
    }
  });
});

describe("setting up the first shop", () => {
  const body = { shopName: "Maple Demo Works", yourName: "Robin Demo", timeZone: "America/Denver" };

  it("needs a session", async () => {
    expect((await call(shops, "/api/v1/shops", { body })).status).toBe(401);
  });

  it("makes the shop with the person as owner, and a repeat makes nothing new", async () => {
    const email = fresh();
    const token = await signIn(db, email);
    const res = await call(shops, "/api/v1/shops", { body, token });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      shop: { name: "Maple Demo Works", timeZone: "America/Denver", role: "owner" },
    });
    const again = await call(shops, "/api/v1/shops", {
      body: { ...body, shopName: "Another Name" },
      token,
    });
    expect((await again.json()).shop.name).toBe("Maple Demo Works");
    const count = await db.query<{ n: number }>(
      `select count(*)::int as n from app.memberships m join app.users u on u.id = m.user_id where u.email = $1`,
      [email],
    );
    expect(count.rows[0]!.n).toBe(1);
    const who = await (await call(me, "/api/v1/me", { token })).json();
    expect(who).toEqual({
      user: { email, name: "Robin Demo" },
      shop: { name: "Maple Demo Works", timeZone: "America/Denver", role: "owner" },
    });
  });

  it("refuses a time zone the runtime does not know, and blank names, with plain messages", async () => {
    const token = await signIn(db, fresh());
    const res = await call(shops, "/api/v1/shops", {
      body: { shopName: "  ", yourName: "", timeZone: "Mars/Olympus_Mons" },
      token,
    });
    expect(res.status).toBe(400);
    const { error } = await res.json();
    expect(error.fields).toEqual({
      shopName: "Type your shop's name.",
      yourName: "Type your name.",
      timeZone: "Pick a time zone from the list.",
    });
  });
});
