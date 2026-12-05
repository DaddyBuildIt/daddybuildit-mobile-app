import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPgDb,
  listMigrations,
  migrate,
  seedDemo,
  sha256Hex,
  withPublic,
  withUser,
  type Db,
  type DbConnection,
  type DemoSeed,
} from "../src/index";
import { dropDatabase, REAL_SERVER_URL, realDatabaseUrl, rolledBack } from "./helpers";

/**
 * A backup that restores. On the throwaway Postgres server named by
 * BB_TEST_PG_URL: build a database (every migration, the demo shops), take a
 * backup with pg_dump, restore it with pg_restore into a second empty
 * database, and prove the copy is whole and still keeps shops apart. Both
 * scratch databases are dropped afterwards, also when a step fails.
 * Run it with `npm run test:restore` (README "A backup that restores").
 */

const run = promisify(execFile);
const PG_BIN = process.env.BB_PG_BIN_DIR || "/usr/lib/postgresql/16/bin";

const suffix = randomBytes(6).toString("hex");
const SOURCE = `bb_restore_src_${suffix}`;
const COPY = `bb_restore_copy_${suffix}`;
const LOGIN = `bb_restore_web_${suffix}`;

/** Everything the check compares: each key is a list of plain lines, sorted. */

const USER_OBJECTS = `n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\\_%'`;

/** One query per kind of thing, each giving lines of text. */
const LISTS = {
  tables: `select n.nspname || '.' || c.relname || ' kind=' || c.relkind::text || ' owner=' || pg_get_userbyid(c.relowner)
             || ' comment=' || md5(coalesce(obj_description(c.oid, 'pg_class'), '')) as line
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where c.relkind in ('r', 'p', 'v', 'm', 'S') and ${USER_OBJECTS}`,
  columns: `select n.nspname || '.' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
             || ' notnull=' || a.attnotnull || ' default=' || coalesce(pg_get_expr(d.adbin, d.adrelid), '-')
             || ' comment=' || md5(coalesce(col_description(c.oid, a.attnum), '')) as line
           from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
           left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
           where a.attnum > 0 and not a.attisdropped and c.relkind in ('r', 'p', 'v', 'm') and ${USER_OBJECTS}`,
  rowSecurity: `select n.nspname || '.' || c.relname || ' enabled=' || c.relrowsecurity || ' forced=' || c.relforcerowsecurity as line
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where c.relkind in ('r', 'p') and ${USER_OBJECTS}`,
  policies: `select schemaname || '.' || tablename || ' policy=' || policyname || ' permissive=' || permissive
             || ' roles=' || array_to_string(roles, ',') || ' cmd=' || cmd
             || ' using=' || coalesce(qual, '-') || ' check=' || coalesce(with_check, '-') as line
           from pg_policies`,
  tableGrants: `select n.nspname || '.' || c.relname || ' ' || pg_get_userbyid(x.grantee) || ' ' || x.privilege_type || ' grantable=' || x.is_grantable as line
           from pg_class c join pg_namespace n on n.oid = c.relnamespace,
                aclexplode(coalesce(c.relacl, acldefault(case c.relkind when 'S' then 's' else 'r' end::"char", c.relowner))) x
           where c.relkind in ('r', 'p', 'v', 'm', 'S') and ${USER_OBJECTS}`,
  columnGrants: `select n.nspname || '.' || c.relname || '.' || a.attname || ' ' || pg_get_userbyid(x.grantee) || ' ' || x.privilege_type as line
           from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace,
                aclexplode(a.attacl) x
           where a.attacl is not null and not a.attisdropped and ${USER_OBJECTS}`,
  schemaGrants: `select n.nspname || ' owner=' || pg_get_userbyid(n.nspowner) || ' ' || pg_get_userbyid(x.grantee) || ' ' || x.privilege_type as line
           from pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) x
           where ${USER_OBJECTS}`,
  functions: `select p.oid::regprocedure::text || ' owner=' || pg_get_userbyid(p.proowner)
             || ' definer=' || p.prosecdef || ' body=' || md5(pg_get_functiondef(p.oid)) as line
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where ${USER_OBJECTS} and p.prokind in ('f', 'p')`,
  functionGrants: `select p.oid::regprocedure::text || ' ' || coalesce(pg_get_userbyid(x.grantee), 'PUBLIC') || ' ' || x.privilege_type as line
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
                aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
           where ${USER_OBJECTS} and p.prokind in ('f', 'p')`,
  defaultGrants: `select coalesce(n.nspname, '(all)') || ' for=' || pg_get_userbyid(d.defaclrole) || ' type=' || d.defaclobjtype::text
             || ' ' || coalesce(pg_get_userbyid(x.grantee), 'PUBLIC') || ' ' || x.privilege_type as line
           from pg_default_acl d left join pg_namespace n on n.oid = d.defaclnamespace,
                aclexplode(d.defaclacl) x`,
  // The brackets are taken out of a rule's text: a restore may print the same
  // rule with its AND and OR brackets grouped another way.
  constraints: `select c.conrelid::regclass::text || ' ' || c.conname || ' ' || c.contype::text || ' validated=' || c.convalidated
             || ' ' || translate(pg_get_constraintdef(c.oid), '()', '') as line
           from pg_constraint c join pg_namespace n on n.oid = c.connamespace
           where ${USER_OBJECTS}`,
  indexes: `select schemaname || '.' || indexname || ' ' || indexdef as line from pg_indexes
           where schemaname not in ('pg_catalog', 'information_schema')`,
  triggers: `select t.tgrelid::regclass::text || ' ' || t.tgname || ' ' || pg_get_triggerdef(t.oid) as line
           from pg_trigger t where not t.tgisinternal`,
  appliedMigrations: `select name || ' ' || checksum || ' ' || applied_at::text as line from bb_meta.applied_migrations`,
} satisfies Record<string, string>;

type ListName = keyof typeof LISTS;
type Snapshot = Record<ListName, string[]>;
const LIST_NAMES = Object.keys(LISTS) as ListName[];

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Everything the check compares, read from one database. */
async function snapshot(db: Db): Promise<{ lists: Snapshot; rows: Record<string, string> }> {
  const lists = {} as Snapshot;
  for (const key of LIST_NAMES) {
    const r = await db.query<{ line: string }>(LISTS[key]);
    lists[key] = r.rows.map((x) => x.line).sort();
  }
  // The rows of every table: how many, and a fingerprint of all of them.
  const tables = await db.query<{ name: string }>(
    `select n.nspname || '.' || c.relname as name
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p') and ${USER_OBJECTS} order by 1`,
  );
  const rows: Record<string, string> = {};
  for (const { name } of tables.rows) {
    const [schema, table] = name.split(".") as [string, string];
    const r = await db.query<{ n: string; h: string }>(
      `select count(*)::text as n,
              md5(coalesce(string_agg(t::text, E'\\n' order by t::text), '')) as h
       from ${quote(schema)}.${quote(table)} t`,
    );
    rows[name] = `${r.rows[0]!.n} rows, fingerprint ${r.rows[0]!.h}`;
  }
  return { lists, rows };
}

async function onServer(database: string): Promise<DbConnection> {
  return createPgDb(realDatabaseUrl(REAL_SERVER_URL as string, database), { max: 2 });
}

/** The server's own maintenance database, to create and drop the scratch ones. */
async function serverDo(sql: string): Promise<void> {
  const admin = createPgDb(REAL_SERVER_URL as string, { max: 1 });
  try {
    await admin.exec(sql);
  } finally {
    await admin.close();
  }
}

async function exists(database: string): Promise<boolean> {
  const admin = createPgDb(REAL_SERVER_URL as string, { max: 1 });
  try {
    const r = await admin.query("select 1 from pg_database where datname = $1", [database]);
    return r.rows.length > 0;
  } finally {
    await admin.close();
  }
}

/**
 * Every table forces row security, on its owner too, so only a login that row
 * security does not apply to (a superuser, or one with BYPASSRLS) can read
 * every row for a backup. Asked once, before the tests are listed.
 */
async function loginMayBackUp(): Promise<boolean> {
  const admin = createPgDb(REAL_SERVER_URL as string, { max: 1 });
  try {
    const r = await admin.query<{ may: boolean }>(
      "select rolsuper or rolbypassrls as may from pg_roles where rolname = current_user",
    );
    return r.rows[0]?.may === true;
  } finally {
    await admin.close();
  }
}

const MAY_BACK_UP = REAL_SERVER_URL ? await loginMayBackUp() : false;

describe.skipIf(!REAL_SERVER_URL || MAY_BACK_UP)(
  "a login that row security applies to cannot take a backup",
  () => {
    const database = `bb_restore_no_${randomBytes(6).toString("hex")}`;
    let workDir: string | undefined;
    let source: DbConnection | undefined;

    afterAll(async () => {
      await source?.close().catch(() => {});
      await dropDatabase(REAL_SERVER_URL as string, database);
      if (workDir) await rm(workDir, { recursive: true, force: true });
    });

    it("the backup tool refuses outright, instead of writing a backup with rows missing", async () => {
      workDir = await mkdtemp(path.join(tmpdir(), "bb-restore-"));
      await serverDo(`create database ${database}`);
      source = await onServer(database);
      await migrate(source);
      await seedDemo(source);
      await expect(
        run(path.join(PG_BIN, "pg_dump"), [
          "--format=custom",
          `--file=${path.join(workDir, "backup.dump")}`,
          `--dbname=${realDatabaseUrl(REAL_SERVER_URL as string, database)}`,
        ]),
      ).rejects.toThrow(/row-level security policy/);
    });
  },
);

describe.skipIf(!REAL_SERVER_URL || !MAY_BACK_UP)("a backup of the database restores whole", () => {
  let workDir: string | undefined;
  let source: DbConnection | undefined;
  let copy: DbConnection | undefined;
  let web: DbConnection | undefined;
  let seed: DemoSeed;
  let before: Awaited<ReturnType<typeof snapshot>>;
  let after: Awaited<ReturnType<typeof snapshot>>;
  let backupBytes = 0;

  beforeAll(async () => {
    // Fail with a plain message when the backup tools are not there.
    for (const tool of ["pg_dump", "pg_restore"]) {
      if (!existsSync(path.join(PG_BIN, tool))) {
        throw new Error(
          `${tool} not found in ${PG_BIN}; set BB_PG_BIN_DIR to the Postgres 16 bin folder`,
        );
      }
    }
    workDir = await mkdtemp(path.join(tmpdir(), "bb-restore-"));
    const file = path.join(workDir, "backup.dump");

    // 1. A fresh database with every migration and the demo shops.
    await serverDo(`create database ${SOURCE}`);
    source = await onServer(SOURCE);
    await migrate(source);
    seed = await seedDemo(source);
    before = await snapshot(source);

    // 2. Back it up, then restore into a second, empty database.
    const sourceUrl = realDatabaseUrl(REAL_SERVER_URL as string, SOURCE);
    const copyUrl = realDatabaseUrl(REAL_SERVER_URL as string, COPY);
    await run(path.join(PG_BIN, "pg_dump"), [
      "--format=custom",
      `--file=${file}`,
      `--dbname=${sourceUrl}`,
    ]);
    backupBytes = (await stat(file)).size;
    await serverDo(`create database ${COPY}`);
    await run(path.join(PG_BIN, "pg_restore"), ["--exit-on-error", `--dbname=${copyUrl}`, file]);
    copy = await onServer(COPY);
    after = await snapshot(copy);

    // The login the README tells an administrator to create for the web app,
    // made for the restored copy.
    await copy.exec(
      `create role ${LOGIN} login noinherit; grant bb_app, bb_public, bb_auth to ${LOGIN};`,
    );
    web = createPgDb(realDatabaseUrl(REAL_SERVER_URL as string, COPY, LOGIN), { max: 4 });
  });

  afterAll(async () => {
    // Runs after a failed step too. Close every connection, then drop both
    // databases and the login, then check they are really gone.
    await web?.close().catch(() => {});
    await copy?.close().catch(() => {});
    await source?.close().catch(() => {});
    const problems: string[] = [];
    for (const database of [COPY, SOURCE]) {
      try {
        // Wait for the closed connections to leave, as the other tests do. Forcing
        // them off at once reaches a closing socket as an error nobody listens for.
        await dropDatabase(REAL_SERVER_URL as string, database);
      } catch {
        // Something still holds a connection after the wait: force it, so nothing is left behind.
        try {
          await serverDo(`drop database if exists ${database} with (force)`);
        } catch (error) {
          problems.push(`drop database ${database}: ${(error as Error).message}`);
        }
      }
    }
    try {
      await serverDo(`drop role if exists ${LOGIN}`);
    } catch (error) {
      problems.push(`drop role ${LOGIN}: ${(error as Error).message}`);
    }
    if (workDir) await rm(workDir, { recursive: true, force: true });
    for (const database of [SOURCE, COPY]) {
      if (await exists(database)) problems.push(`${database} is still on the server`);
    }
    if (workDir && existsSync(workDir)) problems.push("the backup folder is still on disk");
    if (problems.length > 0) throw new Error(`clean-up failed: ${problems.join("; ")}`);
  });

  it("took a backup and restored it into a second, empty database", () => {
    expect(backupBytes).toBeGreaterThan(10_000);
    expect(SOURCE).not.toBe(COPY);
  });

  it("has the same tables and columns, with the same notes", () => {
    expect(before.lists.tables.length).toBeGreaterThan(20);
    expect(after.lists.tables).toEqual(before.lists.tables);
    expect(after.lists.columns).toEqual(before.lists.columns);
    expect(after.lists.constraints).toEqual(before.lists.constraints);
    expect(after.lists.indexes).toEqual(before.lists.indexes);
    expect(after.lists.triggers).toEqual(before.lists.triggers);
    expect(after.lists.functions).toEqual(before.lists.functions);
    expect(before.lists.functions.length).toBeGreaterThan(20);
  });

  it("has the same number of rows in every table, and the same rows", () => {
    const names = Object.keys(before.rows);
    expect(names.length).toBeGreaterThan(20);
    expect(Object.keys(after.rows)).toEqual(names);
    const filled = names.filter((n) => !before.rows[n]!.startsWith("0 rows"));
    expect(filled.length).toBeGreaterThan(15);
    expect(after.rows).toEqual(before.rows);
  });

  it("still forces row security on every table that had it", () => {
    const forced = (s: Snapshot) =>
      s.rowSecurity.filter((l) => l.endsWith("enabled=true forced=true"));
    expect(forced(before.lists).length).toBeGreaterThan(20);
    expect(after.lists.rowSecurity).toEqual(before.lists.rowSecurity);
    expect(forced(after.lists)).toEqual(forced(before.lists));
    // And every table in the app schema is among them.
    const appLines = after.lists.rowSecurity.filter((l) => l.startsWith("app."));
    expect(appLines.every((l) => l.endsWith("enabled=true forced=true"))).toBe(true);
  });

  it("has the same policies and the same grants for the app's roles", () => {
    expect(before.lists.policies.length).toBeGreaterThan(20);
    expect(after.lists.policies).toEqual(before.lists.policies);
    for (const key of [
      "tableGrants",
      "columnGrants",
      "schemaGrants",
      "functionGrants",
      "defaultGrants",
    ] as const) {
      expect(before.lists[key].length, key).toBeGreaterThan(0);
      expect(after.lists[key], key).toEqual(before.lists[key]);
    }
    for (const role of ["bb_app", "bb_public", "bb_auth"]) {
      expect(
        after.lists.functionGrants.some((l) => l.includes(` ${role} EXECUTE`)),
        role,
      ).toBe(true);
    }
  });

  it("keeps the record of applied migrations whole", () => {
    const files = listMigrations();
    expect(files.length).toBeGreaterThanOrEqual(6);
    expect(after.lists.appliedMigrations).toEqual(before.lists.appliedMigrations);
    expect(after.lists.appliedMigrations).toHaveLength(files.length);
    for (const m of files) {
      expect(
        after.lists.appliedMigrations.some((l) => l.startsWith(`${m.name} ${m.checksum} `)),
      ).toBe(true);
    }
  });

  it("is not fooled: a changed copy is told apart from the original", async () => {
    const changed = await rolledBack(copy!, async (tx) => {
      await tx.exec(
        "alter table app.customers no force row level security; delete from app.events; revoke select on app.quotes from bb_app;",
      );
      return snapshot(tx);
    });
    expect(changed.lists.rowSecurity).not.toEqual(before.lists.rowSecurity);
    expect(changed.rows["app.events"]).not.toEqual(before.rows["app.events"]);
    expect(changed.lists.tableGrants).not.toEqual(before.lists.tableGrants);
    // The rollback left the copy as restored.
    expect((await snapshot(copy!)).lists.rowSecurity).toEqual(before.lists.rowSecurity);
  });

  it("still behaves: a person of one shop sees only their own shop in the restored copy", async () => {
    const shops = [
      { me: seed.shopA, other: seed.shopB },
      { me: seed.shopB, other: seed.shopA },
    ];
    for (const { me, other } of shops) {
      const seen = await withUser(web!, me.ownerId, async (tx) => ({
        orgs: (await tx.query<{ id: string }>("select id from app.organizations")).rows.map(
          (r) => r.id,
        ),
        customerOrgs: (
          await tx.query<{ org_id: string }>("select distinct org_id from app.customers")
        ).rows.map((r) => r.org_id),
        quoteOrgs: (
          await tx.query<{ org_id: string }>("select distinct org_id from app.quotes")
        ).rows.map((r) => r.org_id),
        ofTheOther: (
          await tx.query<{ n: string }>(
            "select count(*)::text as n from app.jobs where org_id = $1",
            [other.orgId],
          )
        ).rows[0]!.n,
        ofMine: (
          await tx.query<{ n: string }>(
            "select count(*)::text as n from app.jobs where org_id = $1",
            [me.orgId],
          )
        ).rows[0]!.n,
      }));
      expect(seen.orgs).toEqual([me.orgId]);
      expect(seen.customerOrgs).toEqual([me.orgId]);
      expect(seen.quoteOrgs).toEqual([me.orgId]);
      expect(seen.ofTheOther).toBe("0");
      expect(Number(seen.ofMine)).toBeGreaterThan(0);
      // Changing the other shop's rows does nothing.
      const changed = await withUser(web!, me.ownerId, (tx) =>
        tx.query("update app.customers set name = 'changed' where org_id = $1", [other.orgId]),
      );
      expect(changed.rowCount).toBe(0);
    }
    // A person in no shop sees nothing.
    const none = await withUser(web!, seed.outsider.userId, (tx) =>
      tx.query("select 1 from app.customers"),
    );
    expect(none.rows).toHaveLength(0);
  });

  it("still serves the customer's page through its link, and nothing else", async () => {
    const quote = await withPublic(web!, (tx) =>
      tx.query("select * from app.public_quote_by_token_hash($1)", [
        sha256Hex(seed.shopA.sent.token),
      ]),
    );
    expect(quote.rows).toHaveLength(1);
    // The web login itself still reads no table.
    await expect(web!.query("select 1 from app.customers limit 1")).rejects.toMatchObject({
      code: "42501",
    });
  });
});
