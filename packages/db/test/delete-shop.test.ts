import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  randomToken,
  sha256Hex,
  withAuth,
  withUser,
  type Db,
  type DbConnection,
  type DemoSeed,
} from "../src/index";
import { attempt, count, one, seededDb, shopTables } from "./helpers";

/** Deleting a whole shop, for account deletion. */

let db: DbConnection;
let seed: DemoSeed;

beforeAll(async () => {
  ({ db, seed } = await seededDb());
});

afterAll(async () => {
  await db.close();
});

/** Every row of a shop, table by table, as JSON text (to prove nothing else changed). */
async function snapshot(tx: Db, orgId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of await shopTables(tx)) {
    const r = await one<{ rows: string | null }>(
      tx,
      `select string_agg(to_jsonb(x)::text, E'\\n' order by x.id) as rows from app.${t} x where org_id = $1`,
      [orgId],
    );
    out[t] = r.rows ?? "";
  }
  const org = await one<{ row: string | null }>(
    tx,
    "select to_jsonb(o)::text as row from app.organizations o where id = $1",
    [orgId],
  );
  out.organizations = org.row ?? "";
  return out;
}

describe("deleting a shop", () => {
  it("is refused for a member who is not an owner, and for an owner of another shop", async () => {
    for (const [userId, orgId] of [
      [seed.shopA.memberId as string, seed.shopA.orgId],
      [seed.shopA.ownerId, seed.shopB.orgId],
      [seed.outsider.userId, seed.shopA.orgId],
    ] as const) {
      await withUser(db, userId, async (tx) => {
        const r = await attempt(tx, "select app.delete_shop($1)", [orgId]);
        expect(!r.ok && r.code).toBe("42501");
      });
    }
    expect(await count(db, "select count(*) as n from app.organizations")).toBe(2);
  });

  it("removes every row of the shop and nothing of the other; events keep counts and lose the shop", async () => {
    const a = seed.shopA.orgId;
    const beforeB = await snapshot(db, seed.shopB.orgId);
    const aEvents = await count(db, "select count(*) as n from app.events where org_id = $1", [a]);
    const anonymousBefore = await count(
      db,
      "select count(*) as n from app.events where org_id is null",
    );
    expect(aEvents).toBeGreaterThan(5);

    // Avery (owner of A only) has a live session that must go too.
    await withAuth(db, async (tx) => {
      await tx.query("select app.auth_request_code($1, $2)", [
        seed.shopA.ownerEmail,
        sha256Hex("246810"),
      ]);
      await tx.query("select * from app.auth_verify_code($1, $2, $3, null)", [
        seed.shopA.ownerEmail,
        sha256Hex("246810"),
        sha256Hex(randomToken()),
      ]);
    });
    expect(
      await count(db, "select count(*) as n from app.sessions where user_id = $1", [
        seed.shopA.ownerId,
      ]),
    ).toBe(1);

    // Mail written for each person (the outbox is the only mail mode, also with a real
    // database). The address and the message are personal data and must go with the person.
    const memberEmail = (
      await one<{ email: string }>(db, "select email from app.users where id = $1", [
        seed.shopA.memberId,
      ])
    ).email;
    await withAuth(db, async (tx) => {
      for (const to of [seed.shopA.ownerEmail, memberEmail, seed.shopB.ownerEmail]) {
        await tx.query("select app.outbox_add($1, 'A message', 'Hello', 'sign_in_code')", [to]);
      }
    });
    const mailTo = (to: string) =>
      count(db, "select count(*) as n from app.email_outbox where to_email = $1", [to]);
    const mailToB = await mailTo(seed.shopB.ownerEmail);
    expect(await mailTo(seed.shopA.ownerEmail)).toBeGreaterThan(0);

    await withUser(db, seed.shopA.ownerId, (tx) => tx.query("select app.delete_shop($1)", [a]));

    for (const t of await shopTables(db)) {
      expect(await count(db, `select count(*) as n from app.${t} where org_id = $1`, [a]), t).toBe(
        0,
      );
    }
    expect(await count(db, "select count(*) as n from app.organizations where id = $1", [a])).toBe(
      0,
    );
    expect(await snapshot(db, seed.shopB.orgId)).toEqual(beforeB);

    const anonymous = await db.query<{
      name: string;
      props: Record<string, unknown>;
      shop_deleted_at: Date | null;
    }>("select name, props, shop_deleted_at from app.events where org_id is null");
    expect(anonymous.rows.length).toBe(anonymousBefore + aEvents + 1);
    expect(anonymous.rows.every((e) => e.shop_deleted_at instanceof Date)).toBe(true);
    expect(anonymous.rows.filter((e) => e.name === "account_deleted")).toHaveLength(1);
    const uuidLike = /[0-9a-f]{8}-[0-9a-f]{4}-/i;
    expect(anonymous.rows.filter((e) => uuidLike.test(JSON.stringify(e.props)))).toEqual([]);

    // People who belonged only to shop A are gone, with their sessions and codes.
    for (const id of [seed.shopA.ownerId, seed.shopA.memberId]) {
      expect(await count(db, "select count(*) as n from app.users where id = $1", [id])).toBe(0);
    }
    expect(
      await count(db, "select count(*) as n from app.sessions where user_id = $1", [
        seed.shopA.ownerId,
      ]),
    ).toBe(0);
    expect(
      await count(db, "select count(*) as n from app.login_codes where email = $1", [
        seed.shopA.ownerEmail,
      ]),
    ).toBe(0);
    // ...and with the mail written to them. Mail to a person who stays is kept.
    expect(await mailTo(seed.shopA.ownerEmail)).toBe(0);
    expect(await mailTo(memberEmail)).toBe(0);
    expect(await mailTo(seed.shopB.ownerEmail)).toBe(mailToB);
    expect(
      await count(db, "select count(*) as n from app.users where id = $1", [seed.shopB.ownerId]),
    ).toBe(1);
    expect(
      await count(db, "select count(*) as n from app.users where id = $1", [seed.outsider.userId]),
    ).toBe(1);

    // Shop B still works as before.
    await withUser(db, seed.shopB.ownerId, async (tx) => {
      expect(await count(tx, "select count(*) as n from app.quotes")).toBeGreaterThan(0);
    });
  });
});
