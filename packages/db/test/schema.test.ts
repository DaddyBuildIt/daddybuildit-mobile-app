import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listMigrations, migrate, type DbConnection } from "../src/index";
import {
  appTables,
  APP_ROLES,
  count,
  emptyDb,
  foreignKeys,
  freshDb,
  NO_SHOP_TABLES,
  one,
  shopTables,
} from "./helpers";

/** The schema itself, read from the Postgres catalogue after building it from nothing. */

let db: DbConnection;

beforeAll(async () => {
  db = await freshDb();
});

afterAll(async () => {
  await db.close();
});

describe("the migrations", () => {
  it("build the schema from nothing, and a second run changes nothing", async () => {
    const empty = await emptyDb();
    try {
      const before = await one<{ r: string }>(empty, "select current_user as r");
      const first = await migrate(empty);
      expect(first.applied).toEqual(listMigrations().map((m) => m.name));
      expect(first.skipped).toEqual([]);
      await empty.query("insert into app.users (email) values ('kept@example.com')");
      const second = await migrate(empty);
      expect(second.applied).toEqual([]);
      expect(second.skipped).toEqual(first.applied);
      expect(await count(empty, "select count(*) as n from app.users")).toBe(1);
      expect(await count(empty, "select count(*) as n from bb_meta.applied_migrations")).toBe(
        first.applied.length,
      );
      // Migrating leaves the connection as who it was, not as bb_owner.
      const role = await one<{ r: string }>(empty, "select current_user as r");
      expect(role.r).toBe(before.r);
      expect(role.r).not.toBe("bb_owner");
    } finally {
      await empty.close();
    }
  });

  it("refuse to go on when an applied migration has since changed", async () => {
    const other = await freshDb();
    try {
      await other.query(
        "update bb_meta.applied_migrations set checksum = 'changed' where name like '0002%'",
      );
      await expect(migrate(other)).rejects.toThrow(/changed after it was applied/);
    } finally {
      await other.close();
    }
  });

  it("are numbered files, each later one running as bb_owner, holding no secret or real data", () => {
    const files = listMigrations();
    expect(files.length).toBeGreaterThanOrEqual(4);
    files.forEach((m, i) => {
      expect(m.name).toMatch(/^\d{4}_[a-z0-9_]+\.sql$/);
      expect(m.name.startsWith(String(i + 1).padStart(4, "0")), m.name).toBe(true);
      const code = m.sql.replace(/--.*$/gm, "").trim();
      if (i > 0) expect(code.startsWith("set local role bb_owner;"), m.name).toBe(true);
      expect(m.sql, m.name).not.toMatch(/password\s+'/i);
      expect(m.sql, m.name).not.toMatch(/\b(sk|rk|whsec|re)_(live|test)_[A-Za-z0-9]{8,}/);
      expect(m.sql, m.name).not.toMatch(
        /\b(create|alter)\s+role\b[^;]*(?<!no)(bypassrls|superuser)/i,
      );
      // No email address, so no person's data, is written into a migration.
      expect(m.sql, m.name).not.toMatch(/'[^'\s@]+@[^'\s@]+\.[a-z]{2,}'/i);
    });
  });
});

describe("row security", () => {
  it("is enabled and forced on every table in schema app", async () => {
    const r = await db.query<{ relname: string; on: boolean; forced: boolean }>(
      `select c.relname, c.relrowsecurity as on, c.relforcerowsecurity as forced
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'app' and c.relkind in ('r', 'p') order by 1`,
    );
    expect(r.rows.length).toBeGreaterThanOrEqual(29);
    expect(r.rows.filter((t) => !t.on || !t.forced)).toEqual([]);
  });

  it("has a bb_app policy on every shop table, and no application role has an open policy", async () => {
    const policies = await db.query<{
      tablename: string;
      policyname: string;
      roles: string[] | string;
      qual: string | null;
      with_check: string | null;
    }>(
      "select tablename, policyname, roles, qual, with_check from pg_policies where schemaname = 'app'",
    );
    const roles = (p: { roles: string[] | string }) =>
      Array.isArray(p.roles) ? p.roles : p.roles.replace(/[{}]/g, "").split(",");
    for (const p of policies.rows) {
      expect(roles(p), `${p.tablename}.${p.policyname}`).not.toContain("public");
      const open = p.qual === "true" || p.with_check === "true";
      if (open) expect(roles(p), `${p.tablename}.${p.policyname} is open`).toEqual(["bb_owner"]);
    }
    for (const t of await shopTables(db)) {
      expect(
        policies.rows.some((p) => p.tablename === t && roles(p).includes("bb_app")),
        t,
      ).toBe(true);
    }
    for (const t of ["login_codes", "sessions", "email_outbox"]) {
      const on = policies.rows.filter((p) => p.tablename === t);
      expect(
        on.map((p) => roles(p)),
        t,
      ).toEqual([["bb_owner"]]);
    }
  });
});

describe("comments", () => {
  it("every table and every column says what it holds and whether it is personal data", async () => {
    const tables = await db.query<{ relname: string; note: string | null }>(
      `select c.relname, obj_description(c.oid, 'pg_class') as note
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'app' and c.relkind in ('r', 'p')`,
    );
    for (const t of tables.rows) {
      expect(t.note, t.relname).toMatch(/\S.*Personal data: (yes|no)( \([^)]*\))?\.$/s);
    }
    const columns = await db.query<{ relname: string; attname: string; note: string | null }>(
      `select c.relname, a.attname, col_description(c.oid, a.attnum) as note
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
       where n.nspname = 'app' and c.relkind in ('r', 'p')`,
    );
    expect(columns.rows.length).toBeGreaterThan(250);
    for (const c of columns.rows) {
      expect(c.note, `${c.relname}.${c.attname}`).toMatch(/\S.*Personal data: (yes|no)\.$/s);
    }
    // A table that says it holds no personal data has no column that does.
    for (const t of tables.rows.filter((x) => x.note?.endsWith("Personal data: no."))) {
      const personal = columns.rows.filter(
        (c) => c.relname === t.relname && c.note?.endsWith("Personal data: yes."),
      );
      expect(
        personal.map((c) => c.attname),
        t.relname,
      ).toEqual([]);
    }
  });
});

describe("roles", () => {
  it("exist, cannot log in, are not superusers and cannot bypass row security", async () => {
    const r = await db.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcanlogin: boolean;
      rolcreaterole: boolean;
      rolcreatedb: boolean;
    }>(
      `select rolname, rolsuper, rolbypassrls, rolcanlogin, rolcreaterole, rolcreatedb from pg_roles
       where rolname in ('bb_owner', 'bb_app', 'bb_public', 'bb_auth') order by 1`,
    );
    expect(r.rows.map((x) => x.rolname)).toEqual(["bb_app", "bb_auth", "bb_owner", "bb_public"]);
    for (const x of r.rows) {
      expect(
        [x.rolsuper, x.rolbypassrls, x.rolcanlogin, x.rolcreaterole, x.rolcreatedb],
        x.rolname,
      ).toEqual([false, false, false, false, false]);
    }
  });

  it("the application roles belong to no other role, so they inherit nothing", async () => {
    const r = await db.query<{ member: string; role: string }>(
      `select m.rolname as member, g.rolname as role from pg_auth_members am
       join pg_roles m on m.oid = am.member join pg_roles g on g.oid = am.roleid
       where m.rolname in ('bb_app', 'bb_public', 'bb_auth', 'bb_owner')`,
    );
    expect(r.rows).toEqual([]);
  });

  it("bb_public and bb_auth hold no privilege on any table; no application role on bb_meta", async () => {
    for (const t of await appTables(db)) {
      for (const role of ["bb_public", "bb_auth"]) {
        const r = await one<{ any: boolean }>(
          db,
          "select has_table_privilege($1, $2, 'select, insert, update, delete, truncate, references, trigger') as any",
          [role, `app.${t}`],
        );
        expect(r.any, `${role} on ${t}`).toBe(false);
        const cols = await one<{ any: boolean }>(
          db,
          "select has_any_column_privilege($1, $2, 'select, insert, update, references') as any",
          [role, `app.${t}`],
        );
        expect(cols.any, `${role} on columns of ${t}`).toBe(false);
      }
      const truncate = await one<{ ok: boolean }>(
        db,
        "select has_table_privilege('bb_app', $1, 'truncate') as ok",
        [`app.${t}`],
      );
      expect(truncate.ok, `bb_app truncate ${t}`).toBe(false);
    }
    for (const role of APP_ROLES) {
      const r = await one<{ ok: boolean }>(
        db,
        "select has_schema_privilege($1, 'bb_meta', 'usage') as ok",
        [role],
      );
      expect(r.ok, role).toBe(false);
      const create = await one<{ ok: boolean }>(
        db,
        "select has_schema_privilege($1, 'app', 'create') as ok",
        [role],
      );
      expect(create.ok, role).toBe(false);
    }
  });

  it("bb_owner owns every table and function in app", async () => {
    const r = await db.query<{ what: string; owner: string }>(
      `select c.relname as what, pg_get_userbyid(c.relowner) as owner from pg_class c
       join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'app'
       union all
       select p.proname, pg_get_userbyid(p.proowner) from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app'`,
    );
    expect(r.rows.length).toBeGreaterThan(60);
    expect(r.rows.filter((x) => x.owner !== "bb_owner")).toEqual([]);
  });

  it("each function can be run only by the roles meant to, and never by everyone", async () => {
    const expected: Record<string, string[]> = {
      approve_public_quote: ["bb_public"],
      public_quote_by_token_hash: ["bb_public"],
      auth_create_first_shop: ["bb_auth"],
      auth_purge_expired: ["bb_auth"],
      auth_request_code: ["bb_auth"],
      auth_session_by_token_hash: ["bb_auth"],
      auth_sign_out: ["bb_auth"],
      auth_verify_code: ["bb_auth"],
      outbox_add: ["bb_auth"],
      delete_shop: ["bb_app"],
      current_user_id: ["bb_app"],
      member_org_ids: ["bb_app"],
      is_shop_owner: ["bb_app"],
      is_sha256_hex: ["bb_app"],
      event_props_ok: ["bb_app"],
      public_lines_ok: ["bb_app"],
    };
    const fns = await db.query<{
      oid: number;
      proname: string;
      secdef: boolean;
      config: string[] | null;
      rettype: string;
    }>(
      `select p.oid, p.proname, p.prosecdef as secdef, p.proconfig as config, format_type(p.prorettype, null) as rettype
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' order by 2`,
    );
    for (const f of fns.rows) {
      const allowed: string[] = [];
      for (const role of APP_ROLES) {
        const r = await one<{ ok: boolean }>(
          db,
          "select has_function_privilege($1, $2::oid, 'execute') as ok",
          [role, f.oid],
        );
        if (r.ok) allowed.push(role);
      }
      const everyone = await one<{ ok: boolean }>(
        db,
        `select exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                        where p.oid = $1 and a.grantee = 0) as ok`,
        [f.oid],
      );
      expect(everyone.ok, `${f.proname} is executable by PUBLIC`).toBe(false);
      const want = f.rettype === "trigger" ? [] : (expected[f.proname] ?? []);
      expect(allowed.sort(), f.proname).toEqual([...want].sort());
      expect(
        f.config?.some((c) => c.startsWith("search_path=")),
        `${f.proname} has no fixed search_path`,
      ).toBe(true);
    }
  });
});

describe("keys between tables", () => {
  it("every shop table has org_id not null (events alone may lose it, with its check)", async () => {
    const shop = await shopTables(db);
    for (const t of await appTables(db)) {
      if (NO_SHOP_TABLES.includes(t)) {
        expect(shop, t).not.toContain(t);
        continue;
      }
      const col = await one<{ notnull: boolean; type: string }>(
        db,
        `select a.attnotnull as notnull, format_type(a.atttypid, a.atttypmod) as type from pg_attribute a
         where a.attrelid = $1::regclass and a.attname = 'org_id'`,
        [`app.${t}`],
      );
      expect(col.type, t).toBe("uuid");
      expect(col.notnull, t).toBe(t !== "events");
    }
    const check = await one<{ def: string }>(
      db,
      `select pg_get_constraintdef(oid) as def from pg_constraint
       where conrelid = 'app.events'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%shop_deleted_at%'`,
    );
    expect(check.def).toMatch(/org_id IS NOT NULL\) OR \(shop_deleted_at IS NOT NULL/);
  });

  it("every foreign key between shop tables includes org_id, matched to org_id", async () => {
    const shop = await shopTables(db);
    const links = (await foreignKeys(db)).filter(
      (f) => shop.includes(f.table) && shop.includes(f.refTable),
    );
    expect(links.length).toBeGreaterThanOrEqual(20);
    for (const f of links) {
      const i = f.columns.indexOf("org_id");
      expect(i, `${f.table}.${f.name}`).toBeGreaterThanOrEqual(0);
      expect(f.refColumns[i], `${f.table}.${f.name}`).toBe("org_id");
    }
  });

  it("every shop table points at its shop through org_id, removed with the shop", async () => {
    const fks = await foreignKeys(db);
    for (const t of await shopTables(db)) {
      const toShop = fks.filter((f) => f.table === t && f.refTable === "organizations");
      expect(
        toShop.map((f) => [f.columns, f.refColumns]),
        t,
      ).toEqual([[["org_id"], ["id"]]]);
      // c = cascade; events: n = set null (its rows are anonymised first).
      expect(toShop[0]?.deleteAction, t).toBe(t === "events" ? "n" : "c");
    }
  });
});
