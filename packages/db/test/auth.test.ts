import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  randomToken,
  sha256Hex,
  withAuth,
  withPublic,
  withUser,
  type DbConnection,
} from "../src/index";
import { attempt, count, freshDb, one, rolledBack } from "./helpers";

/**
 * Sign-in: emailed one-time codes and sessions, reached only through the
 * auth_* functions as bb_auth. The server's keyed hash is stood in for here by
 * a plain SHA-256; the database only ever sees hashes.
 */

let db: DbConnection;

beforeAll(async () => {
  db = await freshDb();
});

afterAll(async () => {
  await db.close();
});

interface Verified {
  status: string;
  user_id: string | null;
  session_id: string | null;
  session_expires_at: Date | null;
  has_shop: boolean | null;
  attempts_left: number;
}

const requestCode = (email: string, code: string) =>
  withAuth(
    db,
    async (tx) =>
      (
        await one<{ s: string }>(tx, "select app.auth_request_code($1, $2) as s", [
          email,
          sha256Hex(code),
        ])
      ).s,
  );

const verify = (email: string, code: string, sessionToken = randomToken()) =>
  withAuth(db, (tx) =>
    one<Verified>(tx, "select * from app.auth_verify_code($1, $2, $3, $4)", [
      email,
      sha256Hex(code),
      sha256Hex(sessionToken),
      "Mozilla/5.0 (test)",
    ]),
  );

const session = (token: string) =>
  withAuth(db, (tx) =>
    tx.query<{
      session_id: string;
      user_id: string;
      email: string;
      name: string | null;
      expires_at: Date;
    }>("select * from app.auth_session_by_token_hash($1)", [sha256Hex(token)]),
  );

describe("one-time codes", () => {
  it("work once, for the address they were sent to, and make the person on first use", async () => {
    expect(await requestCode("Pat.Demo@Example.com ", "123456")).toBe("sent");
    const wrong = await verify("pat.demo@example.com", "654321");
    expect(wrong).toMatchObject({ status: "invalid", user_id: null, attempts_left: 4 });
    expect((await verify("someone.else@example.com", "123456")).status).toBe("invalid");

    const token = randomToken();
    const ok = await verify("PAT.demo@example.com", "123456", token);
    expect(ok.status).toBe("ok");
    expect(ok.has_shop).toBe(false);
    expect(ok.session_expires_at).toBeInstanceOf(Date);
    const user = await one<{ email: string }>(db, "select email from app.users where id = $1", [
      ok.user_id,
    ]);
    expect(user.email).toBe("pat.demo@example.com");

    expect((await verify("pat.demo@example.com", "123456")).status).toBe("invalid");
    expect((await session(token)).rows[0]?.user_id).toBe(ok.user_id);
    const stored = await db.query<{ code_hash: string }>("select code_hash from app.login_codes");
    for (const r of stored.rows) expect(r.code_hash).not.toContain("123456");
  });

  it("stop working when they expire", async () => {
    await requestCode("late.demo@example.com", "111111");
    await db.query(
      "update app.login_codes set expires_at = now() - interval '1 second' where email = 'late.demo@example.com'",
    );
    expect((await verify("late.demo@example.com", "111111")).status).toBe("expired");
  });

  it("lock after five wrong tries, even against the right code", async () => {
    await requestCode("guess.demo@example.com", "222222");
    const statuses: string[] = [];
    for (let i = 0; i < 5; i++)
      statuses.push((await verify("guess.demo@example.com", `00000${i}`)).status);
    expect(statuses).toEqual(["invalid", "invalid", "invalid", "invalid", "locked"]);
    expect((await verify("guess.demo@example.com", "222222")).status).toBe("locked");
  });

  it("a new code replaces the earlier one", async () => {
    await requestCode("twice.demo@example.com", "333333");
    await requestCode("twice.demo@example.com", "444444");
    expect((await verify("twice.demo@example.com", "333333")).status).toBe("invalid");
    expect((await verify("twice.demo@example.com", "444444")).status).toBe("ok");
  });

  it("are limited to five an hour per address, and refuse a bad address", async () => {
    const results: string[] = [];
    for (let i = 0; i < 6; i++)
      results.push(await requestCode("busy.demo@example.com", `55555${i}`));
    expect(results).toEqual(["sent", "sent", "sent", "sent", "sent", "too_many"]);
    expect(await requestCode("not an address", "666666")).toBe("invalid_email");
  });
});

describe("the daily cap on wrong tries (migration 0011)", () => {
  /** Moves every code of the address back in time, as if it were asked for that long ago. */
  const age = (email: string, interval: string) =>
    db.query(
      "update app.login_codes set created_at = created_at - $2::interval, expires_at = expires_at - $2::interval where email = $1",
      [email, interval],
    );

  /** Asks for a code and gets it wrong `wrong` times. */
  async function guess(email: string, wrong: number): Promise<void> {
    expect(await requestCode(email, "987654")).toBe("sent");
    for (let i = 0; i < wrong; i++) await verify(email, `10000${i}`);
  }

  it("gives no new code for a day once an address has had 20 wrong tries", async () => {
    const email = "guessed.demo@example.com";
    for (let i = 0; i < 4; i++) await guess(email, 5); // 20 wrong tries, four codes this hour
    expect(await requestCode(email, "123123")).toBe("too_many");
    // An hour later the hourly limit is clear, but the day is not.
    await age(email, "23 hours");
    expect(await requestCode(email, "123123")).toBe("too_many");
    // A day after those tries, codes come again.
    await age(email, "1 hour 1 minute");
    expect(await requestCode(email, "123123")).toBe("sent");
    expect((await verify(email, "123123")).status).toBe("ok");
  });

  it("counts wrong tries over the last 24 hours, not codes, so asking often or mistyping a few times never shuts a person out", async () => {
    const email = "forgetful.demo@example.com";
    // 19 wrong tries in a day (one short of the cap), spread over four codes.
    await guess(email, 5);
    await guess(email, 5);
    await guess(email, 5);
    await guess(email, 4);
    await age(email, "2 hours");
    // Asking again and again (25 codes in the day, five an hour) is never capped for the day.
    for (let hour = 0; hour < 5; hour++) {
      for (let i = 0; i < 5; i++) expect(await requestCode(email, `20000${i}`)).toBe("sent");
      expect(await requestCode(email, "200009")).toBe("too_many"); // the hourly limit, as before
      await age(email, "1 hour 1 minute");
    }
    expect(await requestCode(email, "424242")).toBe("sent");
    expect((await verify(email, "424242")).status).toBe("ok");
  });

  it("is per address: another address is not touched", async () => {
    const email = "target.demo@example.com";
    for (let i = 0; i < 4; i++) await guess(email, 5);
    expect(await requestCode(email, "111222")).toBe("too_many");
    expect(await requestCode("bystander.demo@example.com", "111222")).toBe("sent");
  });
});

describe("sessions", () => {
  it("are found by the hash of their token, and gone after signing out", async () => {
    await requestCode("sam.demo@example.com", "777777");
    const token = randomToken();
    const ok = await verify("sam.demo@example.com", "777777", token);
    const found = (await session(token)).rows;
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      user_id: ok.user_id,
      email: "sam.demo@example.com",
      session_id: ok.session_id,
    });
    expect((await session(randomToken())).rows).toEqual([]);

    const out = await withAuth(
      db,
      async (tx) =>
        (await one<{ out: boolean }>(tx, "select app.auth_sign_out($1) as out", [sha256Hex(token)]))
          .out,
    );
    expect(out).toBe(true);
    expect((await session(token)).rows).toEqual([]);
    const again = await withAuth(
      db,
      async (tx) =>
        (await one<{ out: boolean }>(tx, "select app.auth_sign_out($1) as out", [sha256Hex(token)]))
          .out,
    );
    expect(again).toBe(false);
  });

  it("end when they expire, and are purged", async () => {
    await requestCode("old.demo@example.com", "888888");
    const token = randomToken();
    await verify("old.demo@example.com", "888888", token);
    await db.query(
      "update app.sessions set expires_at = now() - interval '1 second' where token_hash = $1",
      [sha256Hex(token)],
    );
    expect((await session(token)).rows).toEqual([]);
    const purged = await withAuth(
      db,
      async (tx) => (await one<{ n: number }>(tx, "select app.auth_purge_expired() as n")).n,
    );
    expect(purged).toBeGreaterThanOrEqual(1);
    expect(
      await count(db, "select count(*) as n from app.sessions where token_hash = $1", [
        sha256Hex(token),
      ]),
    ).toBe(0);
  });
});

describe("the first shop", () => {
  it("is made once for a signed-in person, who owns it and can then see it", async () => {
    await requestCode("new.maker@example.com", "999999");
    const token = randomToken();
    const ok = await verify("new.maker@example.com", "999999", token);
    const make = () =>
      withAuth(
        db,
        async (tx) =>
          (
            await one<{ id: string }>(
              tx,
              "select app.auth_create_first_shop($1, $2, $3, $4) as id",
              [sha256Hex(token), "Demo Maker Shop", "America/Denver", "Dana Demo"],
            )
          ).id,
      );
    const orgId = await make();
    expect(await make()).toBe(orgId);
    expect(
      await count(db, "select count(*) as n from app.memberships where user_id = $1", [ok.user_id]),
    ).toBe(1);
    await withUser(db, ok.user_id as string, async (tx) => {
      const org = await one<{ name: string; time_zone: string }>(
        tx,
        "select name, time_zone from app.organizations",
      );
      expect(org).toEqual({ name: "Demo Maker Shop", time_zone: "America/Denver" });
      const me = await one<{ name: string; role: string }>(
        tx,
        "select u.name, m.role from app.users u join app.memberships m on m.user_id = u.id",
      );
      expect(me).toEqual({ name: "Dana Demo", role: "owner" });
    });
    await requestCode("new.maker@example.com", "121212");
    expect((await verify("new.maker@example.com", "121212")).has_shop).toBe(true);
  });

  it("needs a live session and a real time zone", async () => {
    await withAuth(db, async (tx) => {
      const r = await attempt(
        tx,
        "select app.auth_create_first_shop($1, 'X', 'America/New_York', null)",
        [sha256Hex(randomToken())],
      );
      expect(!r.ok && r.code).toBe("28000");
    });
    await requestCode("tz.demo@example.com", "131313");
    const token = randomToken();
    await verify("tz.demo@example.com", "131313", token);
    await withAuth(db, async (tx) => {
      const r = await attempt(
        tx,
        "select app.auth_create_first_shop($1, 'X', 'Mars/Olympus_Mons', null)",
        [sha256Hex(token)],
      );
      expect(r.ok).toBe(false);
    });
  });
});

describe("sign-in data is out of reach", () => {
  const tables = ["users", "login_codes", "sessions", "email_outbox"];
  const calls = [
    "select app.auth_request_code('x.demo@example.com', repeat('a', 64))",
    "select * from app.auth_verify_code('x.demo@example.com', repeat('a', 64), repeat('b', 64), null)",
    "select * from app.auth_session_by_token_hash(repeat('a', 64))",
    "select app.auth_sign_out(repeat('a', 64))",
    "select app.auth_create_first_shop(repeat('a', 64), 'x', 'UTC', null)",
    "select app.auth_purge_expired()",
    "select app.outbox_add('x.demo@example.com', 's', 'b', 'sign_in_code')",
  ];

  it("bb_auth cannot read or write the tables directly", async () => {
    for (const t of tables) {
      await rolledBack(db, (tx) =>
        withAuth(tx, async (as) => {
          for (const sql of [`select * from app.${t}`, `delete from app.${t}`]) {
            const r = await attempt(as, sql);
            expect(!r.ok && r.code, sql).toBe("42501");
          }
        }),
      );
    }
  });

  it("bb_app and bb_public cannot call the sign-in functions or read the sign-in tables", async () => {
    await requestCode("someone.demo@example.com", "141414");
    const someone = await verify("someone.demo@example.com", "141414");
    for (const run of [
      (fn: Parameters<typeof withPublic>[1]) => rolledBack(db, (tx) => withPublic(tx, fn)),
      (fn: Parameters<typeof withPublic>[1]) =>
        rolledBack(db, (tx) => withUser(tx, someone.user_id as string, fn)),
    ]) {
      await run(async (as) => {
        for (const sql of calls) {
          const r = await attempt(as, sql);
          expect(!r.ok && r.code, sql).toBe("42501");
        }
        for (const t of ["login_codes", "sessions", "email_outbox"]) {
          const r = await attempt(as, `select * from app.${t}`);
          expect(!r.ok && r.code, t).toBe("42501");
        }
      });
    }
  });

  it("the mail sink takes mail from bb_auth only", async () => {
    const id = await withAuth(
      db,
      async (tx) =>
        (
          await one<{ id: string }>(tx, "select app.outbox_add($1, $2, $3, $4) as id", [
            "pat.demo@example.com",
            "Your sign-in code",
            "Your code is 123456",
            "sign_in_code",
          ])
        ).id,
    );
    const row = await one<{ to_email: string; kind: string }>(
      db,
      "select to_email, kind from app.email_outbox where id = $1",
      [id],
    );
    expect(row).toEqual({ to_email: "pat.demo@example.com", kind: "sign_in_code" });
  });
});

describe("old mail (migration 0012)", () => {
  const add = (to: string) =>
    withAuth(
      db,
      async (tx) =>
        (
          await one<{ id: string }>(tx, "select app.outbox_add($1, $2, $3, $4) as id", [
            to,
            "Your sign-in code",
            "Your code is [not kept]",
            "sign_in_code",
          ])
        ).id,
    );
  const ids = async () =>
    (
      await db.query<{ id: string }>("select id from app.email_outbox order by created_at, id")
    ).rows.map((r) => r.id);

  it("is removed once it is 30 days old, for every address, whenever new mail is written", async () => {
    const old = await add("gone.demo@example.com");
    const oldOther = await add("quiet.demo@example.com");
    const young = await add("kept.demo@example.com");
    await db.query(
      "update app.email_outbox set created_at = now() - interval '30 days 1 minute' where id = any($1::uuid[])",
      [[old, oldOther]],
    );
    await db.query(
      "update app.email_outbox set created_at = now() - interval '29 days 23 hours' where id = $1",
      [young],
    );
    const fresh = await add("new.demo@example.com");
    const left = await ids();
    expect(left).not.toContain(old);
    // Mail to an address that got no new mail goes too.
    expect(left).not.toContain(oldOther);
    expect(left).toContain(young);
    expect(left).toContain(fresh);
  });
});
