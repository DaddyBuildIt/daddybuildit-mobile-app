// @vitest-environment node
import { seedDemo, sha256Hex, withUser, type DbConnection, type DemoSeed } from "@benchbook/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as activity } from "@/app/api/v1/activity/route";
import { POST as exportRoute } from "@/app/api/v1/export/route";
import { GET as me } from "@/app/api/v1/me/route";
import { POST as deleteShop } from "@/app/api/v1/shop/delete/route";
import { buildExport } from "@/server/export";
import { INCLUDED, KNOWN_TABLES, LEFT_OUT } from "@/server/export-tables";
import { setFileStoreForTests } from "@/server/storage/file-store";
import { call, signIn, startServer, stopServer } from "./harness";

let db: DbConnection;
let demo: DemoSeed;
let owner: string; // Avery, owner of shop A
let member: string; // Riley, member of shop A
let ownerB: string; // Jordan, owner of shop B

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as any;

beforeAll(async () => {
  db = await startServer();
  demo = await seedDemo(db);
  owner = await signIn(db, demo.shopA.ownerEmail);
  member = await signIn(db, "riley.demo@example.com");
  ownerB = await signIn(db, demo.shopB.ownerEmail);
});
afterAll(async () => {
  await stopServer(db);
});

const doExport = (token: string) => call(exportRoute, "/api/v1/export", { token, body: {} });

/** Every id in a shop-owned table for one shop, read as the database owner. */
async function idsOf(table: string, orgId: string): Promise<string[]> {
  const col = table === "organizations" ? "id" : "org_id";
  const r = await db.query<{ id: string }>(`select id from app.${table} where ${col} = $1`, [
    orgId,
  ]);
  return r.rows.map((x) => x.id);
}

describe("which tables the export covers", () => {
  it("names every table of the database, either exported or left out on purpose", async () => {
    const r = await db.query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = 'app' and table_type = 'BASE TABLE'`,
    );
    const real = r.rows.map((x) => x.table_name).sort();
    const missing = real.filter((t) => !KNOWN_TABLES.includes(t));
    expect(
      missing,
      "a table is in neither INCLUDED nor LEFT_OUT in src/server/export-tables.ts",
    ).toEqual([]);
    const stale = KNOWN_TABLES.filter((t) => !real.includes(t));
    expect(stale, "the export list names a table that no longer exists").toEqual([]);
    expect(new Set(KNOWN_TABLES).size).toBe(KNOWN_TABLES.length);
  });

  it("gives a reason for everything left out, and for every column left out", () => {
    for (const t of LEFT_OUT) expect(t.reason.length).toBeGreaterThan(10);
    for (const t of INCLUDED) {
      for (const reason of Object.values(t.omit ?? {})) expect(reason.length).toBeGreaterThan(10);
    }
  });

  it("says truly why the mail outbox is left out: it exists for a real shop and is kept 30 days", async () => {
    const mail = LEFT_OUT.find((t) => t.table === "email_outbox");
    expect(mail?.reason).not.toMatch(/does not exist|test mail|development/i);
    expect(mail?.reason).toMatch(/30 days/);
    // The 30 days are the database's own rule (migration 0012).
    const fn = await db.query<{ note: string }>(
      "select obj_description('app.outbox_add(text, text, text, text)'::regprocedure, 'pg_proc') as note",
    );
    expect(fn.rows[0]!.note).toMatch(/30 days/);
  });

  it("only leaves out columns that exist", async () => {
    for (const t of INCLUDED) {
      for (const column of Object.keys(t.omit ?? {})) {
        const r = await db.query(
          `select 1 from information_schema.columns
            where table_schema = 'app' and table_name = $1 and column_name = $2`,
          [t.table, column],
        );
        expect(r.rowCount, `${t.table}.${column}`).toBe(1);
      }
    }
  });
});

describe("export", () => {
  it("answers with a file to save, never cached", async () => {
    const res = await doExport(owner);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(
      /^attachment; filename="benchbook-export-\d{4}-\d{2}-\d{2}\.json"$/,
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("says what it is, when it was made, whose it is and how to read it", async () => {
    const doc = await json(await doExport(owner));
    expect(doc.shopName).toBe(demo.shopA.name);
    expect(doc.shopTimeZone).toBe("America/New_York");
    expect(new Date(doc.madeAt).toISOString()).toBe(doc.madeAt);
    expect(doc.madeAtInShopTime).toMatch(/20\d\d/);
    expect(doc.what).toMatch(/export/i);
    expect(doc.howToRead.join(" ")).toMatch(/cents/);
    expect(JSON.stringify(doc)).not.toMatch(/[–—]/); // no en or em dashes
    expect(doc.tables.quote_versions[0]).toHaveProperty("price_cents");
  });

  it("holds every row of the shop for every included table, and no row of another shop", async () => {
    const doc = await json(await doExport(owner));
    for (const t of INCLUDED) {
      const mine = (await idsOf(t.table, demo.shopA.orgId)).sort();
      const exported = (doc.tables[t.table] as { id: string }[]).map((r) => r.id).sort();
      // The export itself adds an `exports` row and an audit row after reading, so it holds the rows from before.
      if (t.table === "exports" || t.table === "audit_log") {
        for (const id of exported) expect(mine).toContain(id);
        expect(exported.length).toBeGreaterThan(0);
      } else {
        expect(exported, t.table).toEqual(mine);
        expect(exported.length, `${t.table} should have demo rows`).toBeGreaterThan(0);
      }
      const theirs = new Set(await idsOf(t.table, demo.shopB.orgId));
      for (const id of exported)
        expect(theirs.has(id), `${t.table} holds another shop's row`).toBe(false);
      expect(doc.rowCounts[t.table]).toBe(exported.length);
    }
    expect(doc.tables.organizations).toHaveLength(1);
    expect(JSON.stringify(doc)).not.toContain(demo.shopB.name);
  });

  it("keeps other shops' people out, and holds the team by name and email only", async () => {
    const doc = await json(await doExport(owner));
    const emails = (doc.tables.memberships as { person_email: string }[]).map(
      (m) => m.person_email,
    );
    expect(emails.sort()).toEqual(["avery.demo@example.com", "riley.demo@example.com"]);
    expect(JSON.stringify(doc)).not.toContain(demo.shopB.ownerEmail);
    for (const m of doc.tables.memberships) {
      expect(Object.keys(m).sort()).toEqual(
        ["created_at", "id", "org_id", "person_email", "person_name", "role", "user_id"].sort(),
      );
    }
  });

  it("holds no token hash, code hash or session", async () => {
    const doc = await json(await doExport(owner));
    const text = JSON.stringify(doc);
    for (const name of ["sessions", "login_codes", "users", "idempotency_keys", "events"]) {
      expect(doc.tables[name], name).toBeUndefined();
    }
    // The notes under "leftOut" name the columns; the tables themselves must not hold them.
    expect(JSON.stringify(doc.tables)).not.toMatch(
      /token_hash|code_hash|storage_path|provider_customer_id/,
    );
    const secrets = [
      ...(await db.query<{ h: string }>("select token_hash as h from app.sessions")).rows,
      ...(await db.query<{ h: string }>("select code_hash as h from app.login_codes")).rows,
      ...(await db.query<{ h: string }>("select token_hash as h from app.share_links")).rows,
      ...(
        await db.query<{ h: string }>("select request_fingerprint as h from app.idempotency_keys")
      ).rows,
    ].map((r) => r.h);
    expect(secrets.length).toBeGreaterThan(3);
    for (const h of secrets) expect(text).not.toContain(h);
    for (const raw of [demo.shopA.sent.token, demo.shopA.sent.revokedToken, owner, member]) {
      expect(text).not.toContain(raw);
      expect(text).not.toContain(sha256Hex(raw));
    }
    // Share links keep what is useful: when they end and whether they were turned off.
    expect(doc.tables.share_links[0]).toHaveProperty("expires_at");
    expect(doc.leftOut.map((l: { table: string }) => l.table)).toContain("sessions");
  });

  it("is recorded in exports, in the activity log and as an event with counts only", async () => {
    const before = await db.query<{ n: number }>(
      "select count(*)::int as n from app.exports where org_id = $1 and requested_by is not null",
      [demo.shopA.orgId],
    );
    const res = await doExport(owner);
    expect(res.status).toBe(200);
    const rows = await db.query<{ status: string; format: string; requested_by: string }>(
      "select status, format, requested_by from app.exports where org_id = $1 order by requested_at desc, id limit 1",
      [demo.shopA.orgId],
    );
    expect(rows.rows[0]).toMatchObject({
      status: "ready",
      format: "json",
      requested_by: demo.shopA.ownerId,
    });
    const after = await db.query<{ n: number }>(
      "select count(*)::int as n from app.exports where org_id = $1 and requested_by is not null",
      [demo.shopA.orgId],
    );
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n + 1);

    const ev = await db.query<{ props: Record<string, unknown> }>(
      "select props from app.events where org_id = $1 and name = 'export_made' order by occurred_at desc limit 1",
      [demo.shopA.orgId],
    );
    const props = ev.rows[0]!.props;
    expect(Object.keys(props).sort()).toEqual(["bytes", "rows", "tables"]);
    for (const v of Object.values(props)) expect(typeof v).toBe("number");

    const log = await db.query(
      "select 1 from app.audit_log where org_id = $1 and table_name = 'exports' and action = 'insert' and actor_user_id = $2",
      [demo.shopA.orgId, demo.shopA.ownerId],
    );
    expect(log.rowCount).toBeGreaterThan(0);
  });

  it("lets any member export, and needs a signed-in person", async () => {
    const res = await doExport(member);
    expect(res.status).toBe(200);
    expect((await json(res)).shopName).toBe(demo.shopA.name);
    const none = await call(exportRoute, "/api/v1/export", { body: {} });
    expect(none.status).toBe(401);
    const cross = await call(exportRoute, "/api/v1/export", { token: owner, body: {}, bare: true });
    expect(cross.status).toBe(403);
  });

  it("shows the other shop only its own rows", async () => {
    const doc = await json(await doExport(ownerB));
    expect(doc.shopName).toBe(demo.shopB.name);
    const customerIds = (doc.tables.customers as { id: string }[]).map((c) => c.id).sort();
    expect(customerIds).toEqual((await idsOf("customers", demo.shopB.orgId)).sort());
  });
});

describe("export limits", () => {
  it("reads in small pages without losing a row, and refuses a shop over the row limit", async () => {
    const run = <T>(fn: Parameters<typeof withUser<T>>[2]) => withUser(db, demo.shopA.ownerId, fn);
    const base = {
      shopId: demo.shopA.orgId,
      shopName: demo.shopA.name,
      timeZone: "America/New_York",
      now: new Date(),
    };
    const whole = await run((tx) => buildExport(tx, base));
    const paged = await run((tx) => buildExport(tx, { ...base, limits: { pageRows: 2 } }));
    expect(whole.tooLarge).toBe(false);
    expect(paged.tooLarge).toBe(false);
    if (whole.tooLarge || paged.tooLarge) return;
    expect(JSON.parse(paged.text).tables).toEqual(JSON.parse(whole.text).tables);
    const small = await run((tx) => buildExport(tx, { ...base, limits: { maxRows: 10 } }));
    expect(small).toEqual({ tooLarge: true });
  });
});

describe("activity", () => {
  const page = async (token: string, query: string) =>
    call(activity, `/api/v1/activity${query}`, { token });

  it("pages newest first with no gaps and no repeats", async () => {
    const total = await db.query<{ n: number }>(
      `select count(*)::int as n from app.audit_log
        where org_id = $1 and not (table_name = 'exports' and action = 'update')`,
      [demo.shopA.orgId],
    );
    const seen: { id: string; at: string }[] = [];
    let before: string | null = null;
    let pages = 0;
    do {
      const q: string = `?limit=7${before ? `&before=${encodeURIComponent(before)}` : ""}`;
      const res = await page(owner, q);
      expect(res.status).toBe(200);
      const body = await json(res);
      expect(body.entries.length).toBeLessThanOrEqual(7);
      seen.push(...body.entries);
      before = body.next;
      pages++;
    } while (before && pages < 100);
    expect(pages).toBeGreaterThan(1);
    expect(seen.length).toBe(total.rows[0]!.n);
    expect(new Set(seen.map((e) => e.id)).size).toBe(seen.length);
    for (let i = 1; i < seen.length; i++) {
      expect(new Date(seen[i - 1]!.at).getTime()).toBeGreaterThanOrEqual(
        new Date(seen[i]!.at).getTime(),
      );
    }
  });

  it("never shows another shop's entries, and says things in plain words", async () => {
    const theirs = new Set(
      (
        await db.query<{ id: string }>("select id from app.audit_log where org_id = $1", [
          demo.shopB.orgId,
        ])
      ).rows.map((r) => r.id),
    );
    expect(theirs.size).toBeGreaterThan(0);
    const body = await json(await page(owner, "?limit=50"));
    for (const e of body.entries) {
      expect(theirs.has(e.id)).toBe(false);
      expect(e.what).toMatch(/^(added|changed|deleted|exported|approved) /);
      expect(e.what).not.toMatch(/_|app\./);
      expect(e.who).not.toBe("");
    }
    const fromB = await json(await page(ownerB, "?limit=50"));
    for (const e of fromB.entries) expect(theirs.has(e.id)).toBe(true);
  });

  it("shows an export as 'You exported everything'", async () => {
    await doExport(owner);
    const body = await json(await page(owner, "?limit=3"));
    const mine = body.entries.find((e: { what: string }) => e.what === "exported everything");
    expect(mine).toMatchObject({ who: "Avery Demo", isYou: true });
    const seenByMember = await json(await page(member, "?limit=10"));
    const same = seenByMember.entries.find((e: { id: string }) => e.id === mine.id);
    expect(same).toMatchObject({ who: "Avery Demo", isYou: false });
  });

  it("refuses a limit or page marker that is not right, and needs sign-in", async () => {
    expect((await page(owner, "?limit=0")).status).toBe(400);
    expect((await page(owner, "?limit=500")).status).toBe(400);
    expect((await page(owner, "?before=nonsense")).status).toBe(400);
    expect(
      (await page(owner, "?before=2026-01-01%2000:00:00%2B00|x'; drop table app.users; --")).status,
    ).toBe(400);
    expect((await call(activity, "/api/v1/activity")).status).toBe(401);
  });
});

describe("deleting the shop", () => {
  const del = (token: string, shopNameTyped: string) =>
    call(deleteShop, "/api/v1/shop/delete", { token, body: { shopNameTyped } });

  async function everythingOf(orgId: string): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    for (const t of INCLUDED) out[t.table] = (await idsOf(t.table, orgId)).sort();
    out.events = (
      await db.query<{ id: string }>("select id from app.events where org_id = $1", [orgId])
    ).rows
      .map((r) => r.id)
      .sort();
    return out;
  }

  it("refuses a member with a plain message, and deletes nothing", async () => {
    const before = await everythingOf(demo.shopA.orgId);
    const res = await del(member, demo.shopA.name);
    expect(res.status).toBe(403);
    const body = await json(res);
    expect(body.error.message).toMatch(/owner/i);
    expect(body.error.message).not.toMatch(/[–—]/);
    expect(await everythingOf(demo.shopA.orgId)).toEqual(before);
    expect((await call(me, "/api/v1/me", { token: member })).status).toBe(200);
  });

  it("refuses a wrong name, and deletes nothing", async () => {
    const before = await everythingOf(demo.shopA.orgId);
    for (const wrong of ["", "Birchbrook", demo.shopB.name]) {
      const res = await del(owner, wrong);
      expect(res.status, wrong).toBe(400);
    }
    expect(await everythingOf(demo.shopA.orgId)).toEqual(before);
  });

  it("needs a signed-in person and a same-site request", async () => {
    expect(
      (await call(deleteShop, "/api/v1/shop/delete", { body: { shopNameTyped: "x" } })).status,
    ).toBe(401);
    const cross = await call(deleteShop, "/api/v1/shop/delete", {
      token: owner,
      body: { shopNameTyped: demo.shopA.name },
      bare: true,
    });
    expect(cross.status).toBe(403);
    expect((await call(me, "/api/v1/me", { token: owner })).status).toBe(200);
  });

  it("deletes the shop and its people, leaves the other shop alone, and ends the session", async () => {
    const otherBefore = await everythingOf(demo.shopB.orgId);
    expect(Object.values(otherBefore).flat().length).toBeGreaterThan(20);
    const eventsA = (await everythingOf(demo.shopA.orgId)).events!;
    expect(eventsA.length).toBeGreaterThan(0);

    // The stored files (receipt photos) of each shop, and a store that records what it removes.
    const pathsOf = async (orgId: string) =>
      (
        await db.query<{ storage_path: string }>(
          "select storage_path from app.files where org_id = $1",
          [orgId],
        )
      ).rows
        .map((r) => r.storage_path)
        .sort();
    const filesA = await pathsOf(demo.shopA.orgId);
    const filesB = await pathsOf(demo.shopB.orgId);
    expect(filesA.length).toBeGreaterThan(0);
    const removed: string[] = [];
    setFileStoreForTests({
      put: async () => {},
      get: async () => null,
      delete: async (p: string) => {
        removed.push(p);
      },
    });

    // The name matches without regard to capitals or extra spaces.
    let res: Response;
    try {
      res = await del(owner, `  ${demo.shopA.name.toUpperCase()} `);
    } finally {
      setFileStoreForTests(undefined);
    }
    expect(res.status).toBe(200);
    // The files' bytes go with their rows: every one of shop A's, none of shop B's.
    expect([...removed].sort()).toEqual(filesA);
    expect(removed.filter((p) => filesB.includes(p))).toEqual([]);
    expect(await json(res)).toEqual({ deleted: true });
    expect(res.headers.get("set-cookie")).toMatch(/bb_session=;.*Max-Age=0/);

    // Every row of the shop is gone.
    for (const t of INCLUDED) {
      expect(await idsOf(t.table, demo.shopA.orgId), t.table).toEqual([]);
    }
    // Its events keep their counts but lose the shop, and one account_deleted event remains.
    const gone = await db.query<{ n: number }>(
      "select count(*)::int as n from app.events where id = any($1::uuid[]) and org_id is null and shop_deleted_at is not null",
      [eventsA],
    );
    expect(gone.rows[0]!.n).toBe(eventsA.length);
    const accountDeleted = await db.query(
      "select 1 from app.events where name = 'account_deleted' and org_id is null",
    );
    expect(accountDeleted.rowCount).toBe(1);
    // The people who belonged only to this shop, and their sessions, are gone.
    const people = await db.query("select 1 from app.users where id in ($1, $2)", [
      demo.shopA.ownerId,
      demo.shopA.memberId,
    ]);
    expect(people.rowCount).toBe(0);
    const sessions = await db.query("select 1 from app.sessions where user_id in ($1, $2)", [
      demo.shopA.ownerId,
      demo.shopA.memberId,
    ]);
    expect(sessions.rowCount).toBe(0);

    // The other shop is untouched, and its owner still signs in.
    expect(await everythingOf(demo.shopB.orgId)).toEqual(otherBefore);
    expect((await call(me, "/api/v1/me", { token: ownerB })).status).toBe(200);

    // The old cookie no longer works, for the owner or the member.
    expect((await call(me, "/api/v1/me", { token: owner })).status).toBe(401);
    expect((await call(exportRoute, "/api/v1/export", { token: owner, body: {} })).status).toBe(
      401,
    );
    expect((await call(me, "/api/v1/me", { token: member })).status).toBe(401);
  });

  it("lets the same email start again with no shop", async () => {
    const again = await signIn(db, demo.shopA.ownerEmail);
    const res = await call(me, "/api/v1/me", { token: again });
    expect(res.status).toBe(200);
    expect((await json(res)).shop ?? null).toBeNull();
    expect((await doExport(again)).status).toBe(409);
  });
});
