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
import {
  appTables,
  count,
  freshDb,
  insertRowSql,
  newerVersionRow,
  one,
  REAL_SERVER_URL,
  realDatabaseUrl,
  sendVersion,
  startChange,
} from "./helpers";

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

  /** Sessions in this database that are waiting for a lock somebody else holds. */
  const waiting = () =>
    count(
      admin,
      `select count(distinct w.pid) as n from pg_locks w
        where not w.granted and exists (
          select 1 from pg_locks h join pg_database d on d.oid = h.database
           where h.pid = w.pid and d.datname = current_database())`,
    );

  async function untilSomeoneWaits(): Promise<void> {
    for (let i = 0; i < 200; i++) {
      if ((await waiting()) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("nobody waited for the quote's lock");
  }

  /** A promise and the function that lets it go. */
  function gate(): { opened: Promise<void>; open: () => void } {
    let open = () => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { opened, open };
  }

  const approveSql = "select * from app.approve_public_quote($1, $2, $3, $4::inet, $5)";
  const approveArgs = (token: string, fingerprint: string) => [
    sha256Hex(token),
    fingerprint,
    "Morgan Placeholder",
    "198.51.100.7",
    "Mozilla/5.0 (test phone)",
  ];

  it("an approval waits for the shop's change to the same quote, then refuses the replaced version", async () => {
    const { token, fingerprint, quoteId, versionId } = seed.shopB.sent;
    const newer = await newerVersionRow(admin, versionId);
    const locked = gate();
    const go = gate();

    // The shop: takes the quote's lock, then starts a new version.
    const shop = withUser(web, seed.shopB.ownerId, async (tx) => {
      await tx.query("select status from app.quotes where id = $1 for update", [quoteId]);
      locked.open();
      await go.opened;
      await tx.query(insertRowSql("quote_versions"), [JSON.stringify(newer)]);
    });
    await locked.opened;

    // The customer, at the same moment, on another connection.
    let settled = false;
    const customer = withPublic(web, (tx) =>
      one<{ status: string }>(tx, approveSql, approveArgs(token, fingerprint)),
    ).finally(() => {
      settled = true;
    });
    await untilSomeoneWaits();
    expect(settled).toBe(false);

    go.open();
    await shop;
    expect((await customer).status).toBe("not_found");
    expect(await waiting()).toBe(0);

    const after = await withUser(web, seed.shopB.ownerId, async (tx) => ({
      status: (
        await one<{ status: string }>(tx, "select status from app.quotes where id = $1", [quoteId])
      ).status,
      approvals: await count(
        tx,
        "select count(*) as n from app.approvals where quote_version_id = $1",
        [versionId],
      ),
    }));
    expect(after).toEqual({ status: "sent", approvals: 0 });

    // Put the quote back as it was for the next test.
    await withUser(web, seed.shopB.ownerId, (tx) =>
      tx.query("delete from app.quote_versions where id = $1", [newer.id]),
    );
  });

  it("the shop's change waits for an approval in flight, then sees the quote approved", async () => {
    const { token, fingerprint, quoteId, versionId } = seed.shopB.sent;
    const approved = gate();
    const go = gate();

    // The customer: approves, and the request has not finished yet.
    const customer = withPublic(web, async (tx) => {
      const result = await one<{ status: string }>(tx, approveSql, approveArgs(token, fingerprint));
      approved.open();
      await go.opened;
      return result;
    });
    await approved.opened;

    // The shop, at the same moment: the first thing every change does.
    let settled = false;
    const shop = withUser(web, seed.shopB.ownerId, (tx) =>
      one<{ status: string }>(tx, "select status from app.quotes where id = $1 for update", [
        quoteId,
      ]),
    ).finally(() => {
      settled = true;
    });
    await untilSomeoneWaits();
    expect(settled).toBe(false);

    go.open();
    expect((await customer).status).toBe("approved");
    // Having waited, the shop sees the approval and can refuse to change the quote.
    expect((await shop).status).toBe("approved");
    expect(
      await withUser(web, seed.shopB.ownerId, (tx) =>
        count(tx, "select count(*) as n from app.approvals where quote_version_id = $1", [
          versionId,
        ]),
      ),
    ).toBe(1);
  });

  const jobState = (jobId: string, changeVersionId: string) =>
    withUser(web, seed.shopA.ownerId, async (tx) => ({
      jobVersion: (
        await one<{ v: string }>(tx, "select quote_version_id as v from app.jobs where id = $1", [
          jobId,
        ])
      ).v,
      change: (
        await one<{ status: string }>(
          tx,
          "select status from app.change_orders where quote_version_id = $1",
          [changeVersionId],
        )
      ).status,
      approvals: await count(
        tx,
        "select count(*) as n from app.approvals where quote_version_id = $1",
        [changeVersionId],
      ),
      moves: await count(
        tx,
        "select count(*) as n from app.events where org_id = $1 and name = 'change_order_approved'",
        [seed.shopA.orgId],
      ),
    }));

  it("a change dropped while the customer approves it: the approval waits, then is refused, and the job keeps its version", async () => {
    const { jobId, quoteId, versionId, changeOrderVersionId } = seed.shopA.openJob;
    const sent = await withUser(web, seed.shopA.ownerId, (tx) =>
      sendVersion(tx, changeOrderVersionId),
    );
    const locked = gate();
    const go = gate();

    // The shop: takes the quote's lock, then drops the change the way the app does.
    const shop = withUser(web, seed.shopA.ownerId, async (tx) => {
      await tx.query("select status from app.quotes where id = $1 for update", [quoteId]);
      locked.open();
      await go.opened;
      await tx.query(
        "update app.share_links set revoked_at = now() where quote_version_id = $1 and revoked_at is null",
        [changeOrderVersionId],
      );
      await tx.query(
        "update app.change_orders set status = 'dropped' where quote_version_id = $1",
        [changeOrderVersionId],
      );
      await tx.query("update app.quotes set status = 'approved' where id = $1", [quoteId]);
    });
    await locked.opened;

    // The customer, at the same moment, on another connection.
    let settled = false;
    const customer = withPublic(web, (tx) =>
      one<{ status: string }>(tx, approveSql, approveArgs(sent.token, sent.fingerprint)),
    ).finally(() => {
      settled = true;
    });
    await untilSomeoneWaits();
    expect(settled).toBe(false);

    go.open();
    await shop;
    expect((await customer).status).toBe("not_found");
    expect(await waiting()).toBe(0);
    expect(await jobState(jobId, changeOrderVersionId)).toEqual({
      jobVersion: versionId,
      change: "dropped",
      approvals: 0,
      moves: 0,
    });
  });

  it("two approvals of one change at the same moment: one approves and moves the job, the other waits and finds it done", async () => {
    const { jobId } = seed.shopA.openJob;
    const changeId = await withUser(web, seed.shopA.ownerId, (tx) => startChange(tx, jobId));
    const sent = await withUser(web, seed.shopA.ownerId, (tx) => sendVersion(tx, changeId));
    const approved = gate();
    const go = gate();

    // The first approval has written everything and its request has not finished yet.
    const first = withPublic(web, async (tx) => {
      const result = await one<{ status: string; approval_id: string }>(
        tx,
        approveSql,
        approveArgs(sent.token, sent.fingerprint),
      );
      approved.open();
      await go.opened;
      return result;
    });
    await approved.opened;

    // The second (a second tap, or a second phone), on another connection.
    let settled = false;
    const second = withPublic(web, (tx) =>
      one<{ status: string; approval_id: string }>(
        tx,
        approveSql,
        approveArgs(sent.token, sent.fingerprint),
      ),
    ).finally(() => {
      settled = true;
    });
    await untilSomeoneWaits();
    expect(settled).toBe(false);

    go.open();
    const [a, b] = [await first, await second];
    expect(a.status).toBe("approved");
    expect(b.status).toBe("already_approved");
    expect(b.approval_id).toBe(a.approval_id);
    expect(await waiting()).toBe(0);
    expect(await jobState(jobId, changeId)).toEqual({
      jobVersion: changeId,
      change: "approved",
      approvals: 1,
      moves: 1,
    });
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
