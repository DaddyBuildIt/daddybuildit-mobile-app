import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  parseInt8,
  withAuth,
  withPublic,
  withUser,
  type DbConnection,
  type DemoSeed,
} from "../src/index";
import { one, REAL_SERVER_URL, seededDb } from "./helpers";

/** How a request runs: one transaction, the right role, and back to normal after. */

let db: DbConnection;
let seed: DemoSeed;

beforeAll(async () => {
  ({ db, seed } = await seededDb());
});

afterAll(async () => {
  await db.close();
});

interface Who {
  role: string;
  user_id: string | null;
  superuser: string;
}
const who =
  "select current_user as role, nullif(current_setting('app.user_id', true), '') as user_id, current_setting('is_superuser') as superuser";

describe("withUser, withPublic and withAuth", () => {
  it("run as the restricted role with the user set, and the connection is back to its own role after", async () => {
    // The connection's own role is the administrator's (postgres on PGlite, whatever
    // the host gives on a real server): never an app role, and nobody signed in.
    const outside = await one<Who>(db, who);
    expect(outside.user_id).toBeNull();
    expect(["bb_owner", "bb_app", "bb_public", "bb_auth"]).not.toContain(outside.role);

    const inside = await withUser(db, seed.shopA.ownerId, (tx) => one<Who>(tx, who));
    expect(inside).toEqual({ role: "bb_app", user_id: seed.shopA.ownerId, superuser: "off" });
    expect(await one<Who>(db, who)).toEqual(outside);

    expect(await withPublic(db, (tx) => one<Who>(tx, who))).toEqual({
      role: "bb_public",
      user_id: null,
      superuser: "off",
    });
    expect(await one<Who>(db, who)).toEqual(outside);
    expect(await withAuth(db, (tx) => one<Who>(tx, who))).toEqual({
      role: "bb_auth",
      user_id: null,
      superuser: "off",
    });
    expect(await one<Who>(db, who)).toEqual(outside);
  });

  it("are back to normal after the work throws, and nothing it wrote is kept", async () => {
    const outside = await one<Who>(db, who);
    expect(outside.user_id).toBeNull();
    await expect(
      withUser(db, seed.shopA.ownerId, async (tx) => {
        await tx.query("insert into app.customers (org_id, name) values ($1, 'Thrown Away')", [
          seed.shopA.orgId,
        ]);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await one<Who>(db, who)).toEqual(outside);
    const r = await db.query("select 1 from app.customers where name = 'Thrown Away'");
    expect(r.rows).toEqual([]);
  });

  it("put the role and user back when nested inside an outer transaction", async () => {
    await db.tx(async (tx) => {
      const before = await one<Who>(tx, who);
      await withUser(tx, seed.shopB.ownerId, async (as) => {
        expect((await one<Who>(as, who)).role).toBe("bb_app");
        await withPublic(as, async (p) => {
          expect(await one<Who>(p, who)).toMatchObject({ role: "bb_public", user_id: null });
        });
        expect(await one<Who>(as, who)).toMatchObject({
          role: "bb_app",
          user_id: seed.shopB.ownerId,
        });
      });
      expect(await one<Who>(tx, who)).toEqual(before);
    });
  });

  it("refuse a user id that is not a uuid", () => {
    expect(() => withUser(db, "1 or 1=1", async () => 1)).toThrow(TypeError);
  });
});

describe("the connection", () => {
  // PGlite is one connection, so re-entry would wait forever. A real server
  // gives the inner call another pooled connection, so there is nothing to refuse.
  it.skipIf(REAL_SERVER_URL)(
    "on PGlite, refuses to be used from inside its own transaction instead of hanging",
    async () => {
      await expect(db.tx(async () => db.query("select 1"))).rejects.toThrow(
        /inside its own transaction/,
      );
    },
  );

  it("rolls back a transaction whose error was swallowed, instead of silently committing", async () => {
    await expect(
      db.tx(async (tx) => {
        await tx.query("insert into app.users (email) values ('swallowed@example.com')");
        await tx.query("select 1/0").catch(() => undefined);
      }),
    ).rejects.toThrow(/rolled back/);
    expect(
      (await db.query("select 1 from app.users where email = 'swallowed@example.com'")).rows,
    ).toEqual([]);
  });

  it("keeps the outer transaction when a savepoint fails", async () => {
    await db.tx(async (tx) => {
      await tx.query("insert into app.users (email) values ('kept.outer@example.com')");
      await expect(tx.tx((sp) => sp.query("select 1/0"))).rejects.toThrow();
      await tx.query("insert into app.users (email) values ('kept.after@example.com')");
    });
    const r = await db.query<{ n: number }>(
      "select count(*)::int as n from app.users where email in ('kept.outer@example.com', 'kept.after@example.com')",
    );
    expect(r.rows[0]?.n).toBe(2);
    await db.query("delete from app.users where email like 'kept.%@example.com'");
  });

  it("reads money as whole numbers, refuses unsafe ones, and counts rows like pg", async () => {
    const r = await db.query<{ cents: number; big: number; d: string; n: string }>(
      "select 123456789012::bigint as cents, 9007199254740991::bigint as big, date '2026-12-05' as d, 1.250::numeric(12,3) as n",
    );
    expect(r.rows[0]).toEqual({
      cents: 123456789012,
      big: 9007199254740991,
      d: "2026-12-05",
      n: "1.250",
    });
    expect(r.rowCount).toBe(1);
    await expect(db.query("select 9007199254740993::bigint as too_big")).rejects.toThrow(
      RangeError,
    );
    expect(() => parseInt8("9007199254740993")).toThrow(RangeError);
    const upd = await db.query("update app.organizations set name = name where false");
    expect(upd.rowCount).toBe(0);
  });
});
