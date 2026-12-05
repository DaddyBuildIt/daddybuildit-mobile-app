import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPgDb,
  seedDemo,
  sha256Hex,
  withAuth,
  withPublic,
  withUser,
  type Db,
  type DbConnection,
  type DemoSeed,
} from "../src/index";
import { appTables, freshDb, one, REAL_SERVER_URL, realDatabaseUrl } from "./helpers";

/**
 * What only a real Postgres server can show: the web app's own login (not a
 * superuser), and many requests at once on pooled connections. Runs only when
 * BB_TEST_PG_URL is set (README "Running the tests on a real Postgres server").
 */

const login = `bb_web_test_${randomBytes(6).toString("hex")}`;

interface Who {
  role: string;
  user_id: string | null;
  superuser: string;
}
const who =
  "select current_user as role, nullif(current_setting('app.user_id', true), '') as user_id, current_setting('is_superuser') as superuser";

async function refusal(db: Db, sql: string): Promise<string> {
  try {
    await db.query(sql);
  } catch (error) {
    return (error as { code?: string }).code ?? "?";
  }
  return "allowed";
}

describe.skipIf(!REAL_SERVER_URL)("on a real Postgres server, with the web app's own login", () => {
  let admin: DbConnection;
  let web: DbConnection;
  let single: DbConnection;
  let seed: DemoSeed;

  beforeAll(async () => {
    admin = await freshDb();
    seed = await seedDemo(admin);
    // The login the README tells an administrator to create for the web app.
    await admin.exec(
      `create role ${login} login noinherit; grant bb_app, bb_public, bb_auth to ${login};`,
    );
    const { d } = await one<{ d: string }>(admin, "select current_database() as d");
    const url = realDatabaseUrl(REAL_SERVER_URL as string, d, login);
    web = createPgDb(url, { max: 8 });
    single = createPgDb(url, { max: 1 });
  });

  afterAll(async () => {
    await web?.close();
    await single?.close();
    await admin?.exec(`drop role if exists ${login}`);
    await admin?.close();
  });

  it("is Postgres 16 or newer, the version the design names", async () => {
    const { v } = await one<{ v: string }>(admin, "show server_version_num as v").catch(() =>
      one<{ v: string }>(admin, "select current_setting('server_version_num') as v"),
    );
    expect(Number(v)).toBeGreaterThanOrEqual(160000);
  });

  it("the web login is not a superuser and cannot get around row security", async () => {
    expect(await one<Who>(web, who)).toEqual({ role: login, user_id: null, superuser: "off" });
    const attrs = await one<{ rolsuper: boolean; rolbypassrls: boolean; rolinherit: boolean }>(
      admin,
      "select rolsuper, rolbypassrls, rolinherit from pg_roles where rolname = $1",
      [login],
    );
    expect(attrs).toEqual({ rolsuper: false, rolbypassrls: false, rolinherit: false });
  });

  it("outside withUser, withPublic and withAuth the web login can read no table and call no function", async () => {
    const tables = await appTables(admin);
    expect(tables.length).toBeGreaterThan(20);
    for (const table of tables) {
      expect(await refusal(web, `select 1 from app.${table} limit 1`), table).toBe("42501");
    }
    expect(await refusal(web, "select * from bb_meta.applied_migrations")).toBe("42501");
    expect(
      await refusal(web, `select * from app.public_quote_by_token_hash(repeat('a', 64))`),
    ).toBe("42501");
    expect(
      await refusal(web, "select app.auth_request_code('x.demo@example.com', repeat('a', 64))"),
    ).toBe("42501");
    expect(await refusal(web, "create table app.sneaky (id int)")).toBe("42501");
    expect(await refusal(web, "create table public.sneaky (id int)")).toBe("42501");
  });

  it("the web login cannot become the owner of the tables", async () => {
    expect(await refusal(web, "set role bb_owner")).toBe("42501");
    await expect(web.tx((tx) => tx.exec("set local role bb_owner"))).rejects.toMatchObject({
      code: "42501",
    });
  });

  it("the three doors work for the web login", async () => {
    const orgs = await withUser(web, seed.shopA.ownerId, async (tx) => {
      expect(await one<Who>(tx, who)).toEqual({
        role: "bb_app",
        user_id: seed.shopA.ownerId,
        superuser: "off",
      });
      return (await tx.query<{ id: string }>("select id from app.organizations")).rows;
    });
    expect(orgs).toEqual([{ id: seed.shopA.orgId }]);

    const quote = await withPublic(web, (tx) =>
      tx.query("select * from app.public_quote_by_token_hash($1)", [
        sha256Hex(seed.shopA.sent.token),
      ]),
    );
    expect(quote.rows).toHaveLength(1);

    const status = await withAuth(web, (tx) =>
      one<{ s: string }>(tx, "select app.auth_request_code($1, $2) as s", [
        "pool.demo@example.com",
        sha256Hex("123456"),
      ]),
    );
    expect(typeof status.s).toBe("string");
    expect(await one<Who>(web, who)).toEqual({ role: login, user_id: null, superuser: "off" });
  });

  it("many requests at once on pooled connections each see only their own shop", async () => {
    const people = [
      { userId: seed.shopA.ownerId, orgs: [seed.shopA.orgId] },
      { userId: seed.shopB.ownerId, orgs: [seed.shopB.orgId] },
      { userId: seed.outsider.userId, orgs: [] as string[] },
    ];
    const runs = Array.from({ length: 90 }, (_, i) => people[i % people.length]!);
    const seen = await Promise.all(
      runs.map((person) =>
        withUser(web, person.userId, async (tx) => {
          const first = await one<Who>(tx, who);
          // Give other requests time to run on the other connections.
          await tx.query("select pg_sleep(0.01)");
          const orgs = (
            await tx.query<{ id: string }>("select id from app.organizations order by id")
          ).rows.map((r) => r.id);
          const customers = (
            await tx.query<{ org_id: string }>("select distinct org_id from app.customers")
          ).rows.map((r) => r.org_id);
          const last = await one<Who>(tx, who);
          return { first, last, orgs, customers };
        }),
      ),
    );
    seen.forEach((result, i) => {
      const person = runs[i]!;
      expect(result.first).toEqual({ role: "bb_app", user_id: person.userId, superuser: "off" });
      expect(result.last).toEqual(result.first);
      expect(result.orgs).toEqual(person.orgs);
      expect(result.customers).toEqual(person.orgs);
    });
    // Every pooled connection is back to the plain login with nobody signed in.
    const after = await Promise.all(Array.from({ length: 24 }, () => one<Who>(web, who)));
    for (const row of after) {
      expect(row).toEqual({ role: login, user_id: null, superuser: "off" });
    }
  });

  it("a request that throws leaves its connection clean for the next one", async () => {
    await expect(
      withUser(single, seed.shopA.ownerId, async (tx) => {
        await tx.query("select 1 from app.customers limit 1");
        throw new Error("the request failed");
      }),
    ).rejects.toThrow("the request failed");
    expect(await one<Who>(single, who)).toEqual({ role: login, user_id: null, superuser: "off" });
    expect(await refusal(single, "select 1 from app.customers limit 1")).toBe("42501");

    // A statement the database refuses, then the same connection again.
    await expect(
      withUser(single, seed.shopA.ownerId, (tx) => tx.query("select 1/0")),
    ).rejects.toMatchObject({ code: "22012" });
    expect(await one<Who>(single, who)).toEqual({ role: login, user_id: null, superuser: "off" });
    const again = await withUser(single, seed.shopB.ownerId, (tx) =>
      tx.query<{ id: string }>("select id from app.organizations"),
    );
    expect(again.rows).toEqual([{ id: seed.shopB.orgId }]);
  });
});
