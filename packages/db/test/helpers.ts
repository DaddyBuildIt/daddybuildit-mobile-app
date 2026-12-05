import { randomBytes, randomUUID } from "node:crypto";
import {
  createPgDb,
  createPgliteDb,
  migrate,
  randomToken,
  seedDemo,
  sha256Hex,
  type Db,
  type DbConnection,
  type DemoSeed,
} from "../src/index";

/**
 * When set, the tests run on a real Postgres server instead of PGlite. It is
 * the address of a throwaway server the tests may create databases on, as a
 * login that may create databases and roles (README "Running the tests on a
 * real Postgres server"). Never point it at a server that holds real data.
 */
export const REAL_SERVER_URL = process.env.BB_TEST_PG_URL || undefined;

/** The address of one database on the real server. */
export function realDatabaseUrl(serverUrl: string, database: string, user?: string): string {
  const url = new URL(serverUrl);
  url.pathname = `/${database}`;
  if (user) {
    url.username = user;
    url.password = "";
  }
  return url.toString();
}

async function onServer(serverUrl: string, sql: string): Promise<void> {
  const admin = createPgDb(serverUrl, { max: 1 });
  try {
    await admin.exec(sql);
  } finally {
    await admin.close();
  }
}

/**
 * Drops a test database once its connections have gone. A closed pool's
 * connections take a moment to leave the server, so this waits and tries
 * again instead of forcing them off (which reaches the closing sockets as an
 * error nobody is listening for).
 */
export async function dropDatabase(serverUrl: string, database: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await onServer(serverUrl, `drop database if exists ${database}`);
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== "55006" || attempt >= 40) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

/** A new, empty database on the real server, dropped again when closed. */
async function freshRealDb(serverUrl: string): Promise<DbConnection & { database: string }> {
  const database = `bb_test_${randomBytes(8).toString("hex")}`;
  await onServer(serverUrl, `create database ${database}`);
  const db = createPgDb(realDatabaseUrl(serverUrl, database), { max: 4 });
  return {
    driver: db.driver,
    database,
    query: db.query,
    exec: db.exec,
    tx: db.tx,
    close: async () => {
      await db.close();
      await dropDatabase(serverUrl, database);
    },
  };
}

/** A new, empty database with no migration applied. */
export async function emptyDb(): Promise<DbConnection> {
  return REAL_SERVER_URL ? freshRealDb(REAL_SERVER_URL) : createPgliteDb();
}

/** A new database with every migration applied (in memory unless BB_TEST_PG_URL is set). */
export async function freshDb(): Promise<DbConnection> {
  const db = await emptyDb();
  await migrate(db);
  return db;
}

/** A new in-memory database, migrated and filled with the demo shops. */
export async function seededDb(): Promise<{ db: DbConnection; seed: DemoSeed }> {
  const db = await freshDb();
  const seed = await seedDemo(db);
  return { db, seed };
}

class Rollback extends Error {}

/** Runs fn in a transaction that is always rolled back, and returns what fn returned. */
export async function rolledBack<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  let value: T | undefined;
  try {
    await db.tx(async (tx) => {
      value = await fn(tx);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  return value as T;
}

export type Attempt =
  | { ok: true; rowCount: number; rows: Record<string, unknown>[] }
  | { ok: false; code: string; message: string; constraint: string | undefined };

/** Runs one statement in a savepoint and reports what happened, leaving tx usable. */
export async function attempt(
  tx: Db,
  sql: string,
  params: readonly unknown[] = [],
): Promise<Attempt> {
  try {
    const r = await tx.tx((t) => t.query(sql, params));
    return { ok: true, rowCount: r.rowCount, rows: r.rows };
  } catch (error) {
    const e = error as { code?: string; message?: string; constraint?: string };
    return {
      ok: false,
      code: e.code ?? "?",
      message: e.message ?? String(error),
      constraint: e.constraint,
    };
  }
}

export async function one<T>(tx: Db, sql: string, params: readonly unknown[] = []): Promise<T> {
  const row = (await tx.query<T>(sql, params)).rows[0];
  if (!row) throw new Error(`no row from ${sql}`);
  return row;
}

export async function count(tx: Db, sql: string, params: readonly unknown[] = []): Promise<number> {
  return Number((await one<{ n: number | string }>(tx, sql, params)).n);
}

/** Tables that belong to no shop (they have no org_id). Everything else in app is shop-owned. */
export const NO_SHOP_TABLES = ["email_outbox", "login_codes", "organizations", "sessions", "users"];

export const APP_ROLES = ["bb_app", "bb_public", "bb_auth"] as const;

export async function appTables(tx: Db): Promise<string[]> {
  const r = await tx.query<{ relname: string }>(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'app' and c.relkind in ('r', 'p') order by 1`,
  );
  return r.rows.map((x) => x.relname);
}

/** Every table in app with an org_id column, read from the catalogue. */
export async function shopTables(tx: Db): Promise<string[]> {
  const r = await tx.query<{ relname: string }>(
    `select c.relname from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     join pg_attribute a on a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped
     where n.nspname = 'app' and c.relkind in ('r', 'p') order by 1`,
  );
  return r.rows.map((x) => x.relname);
}

export interface ForeignKey {
  name: string;
  table: string;
  refTable: string;
  columns: string[];
  refColumns: string[];
  deleteAction: string;
}

export async function foreignKeys(tx: Db): Promise<ForeignKey[]> {
  const r = await tx.query<{
    name: string;
    table: string;
    ref_table: string;
    columns: string[];
    ref_columns: string[];
    delete_action: string;
  }>(
    `select con.conname as name, c.relname as table, rc.relname as ref_table,
       array(select a.attname::text from unnest(con.conkey) with ordinality k(attnum, i)
             join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.attnum order by k.i) as columns,
       array(select a.attname::text from unnest(con.confkey) with ordinality k(attnum, i)
             join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.attnum order by k.i) as ref_columns,
       con.confdeltype::text as delete_action
     from pg_constraint con
     join pg_class c on c.oid = con.conrelid
     join pg_namespace n on n.oid = c.relnamespace
     join pg_class rc on rc.oid = con.confrelid
     where con.contype = 'f' and n.nspname = 'app'
     order by 2, 1`,
  );
  return r.rows.map((x) => ({
    name: x.name,
    table: x.table,
    refTable: x.ref_table,
    columns: x.columns,
    refColumns: x.ref_columns,
    deleteAction: x.delete_action,
  }));
}

/** Column sets of every unique index on a table (primary key included), with column types. */
export async function uniqueColumnSets(tx: Db, table: string): Promise<string[][]> {
  const r = await tx.query<{ cols: string[] }>(
    `select array(select a.attname::text from unnest(i.indkey) with ordinality k(attnum, n)
                  join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum order by k.n) as cols
     from pg_index i join pg_class c on c.oid = i.indrelid join pg_namespace ns on ns.oid = c.relnamespace
     where ns.nspname = 'app' and c.relname = $1 and i.indisunique`,
    [table],
  );
  return r.rows.map((x) => x.cols);
}

export async function columnTypes(tx: Db, table: string): Promise<Record<string, string>> {
  const r = await tx.query<{ attname: string; type: string }>(
    `select a.attname, format_type(a.atttypid, a.atttypmod) as type
     from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'app' and c.relname = $1 and a.attnum > 0 and not a.attisdropped`,
    [table],
  );
  return Object.fromEntries(r.rows.map((x) => [x.attname, x.type]));
}

const hex64 = /^[0-9a-f]{64}$/;

/**
 * Gives a copied row new values in every unique column it does not need to
 * keep (org_id, foreign key columns and the columns `keep` names), so that
 * inserting the copy can only fail for the reason a test is about.
 */
export async function freshen(
  tx: Db,
  table: string,
  row: Record<string, unknown>,
  keep: Set<string>,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...row };
  const types = await columnTypes(tx, table);
  const fkColumns = new Set(
    (await foreignKeys(tx)).filter((f) => f.table === table).flatMap((f) => f.columns),
  );
  // A partial unique index on (org_id) where is_current: the copy is not current.
  if ("is_current" in out) out.is_current = false;
  for (const set of await uniqueColumnSets(tx, table)) {
    for (const col of set) {
      if (col === "org_id" || keep.has(col) || (fkColumns.has(col) && col !== "id")) continue;
      const value = out[col];
      const type = types[col] ?? "";
      if (value === null || value === undefined) continue;
      if (type === "uuid") out[col] = randomUUID();
      else if (type === "text" && typeof value === "string" && hex64.test(value))
        out[col] = randomBytes(32).toString("hex");
      else if (type === "text") out[col] = `${String(value)}-${randomBytes(3).toString("hex")}`;
      else if (type === "integer")
        out[col] = Number(value) + 1000 + Math.floor(Math.random() * 1000);
      else throw new Error(`freshen: no rule for ${table}.${col} (${type})`);
    }
  }
  return out;
}

/** The SQL that inserts a whole row given as JSON. */
export function insertRowSql(table: string): string {
  return `insert into app.${table} select * from jsonb_populate_record(null::app.${table}, $1::jsonb)`;
}

/**
 * A copy of a quote version as the next, unsent version of the same quote:
 * what "change this quote" adds. Insert it with insertRowSql("quote_versions").
 */
export async function newerVersionRow(tx: Db, versionId: string): Promise<Record<string, unknown>> {
  const { row } = await one<{ row: Record<string, unknown> }>(
    tx,
    "select to_jsonb(v) as row from app.quote_versions v where v.id = $1",
    [versionId],
  );
  const copy = await freshen(tx, "quote_versions", row, new Set(["quote_id"]));
  copy.version_no = Number(row.version_no) + 1;
  copy.sent_at = null;
  return copy;
}

/**
 * Starts a change to a job the way the app does: a new unsent version copied
 * from the job's version, its change order (open, from the job's version), and
 * the quote back to draft. Run it as the shop (withUser). Returns the new version's id.
 */
export async function startChange(
  tx: Db,
  jobId: string,
  reason = "Customer asked for more",
): Promise<string> {
  const job = await one<{ org_id: string; quote_id: string; quote_version_id: string }>(
    tx,
    "select org_id, quote_id, quote_version_id from app.jobs where id = $1",
    [jobId],
  );
  const newest = await one<{ id: string }>(
    tx,
    "select id from app.quote_versions where quote_id = $1 order by version_no desc limit 1",
    [job.quote_id],
  );
  const copy = await newerVersionRow(tx, newest.id);
  await tx.query(insertRowSql("quote_versions"), [JSON.stringify(copy)]);
  await tx.query(
    `insert into app.change_orders (org_id, job_id, quote_id, quote_version_id, previous_version_id, reason)
     values ($1, $2, $3, $4, $5, $6)`,
    [job.org_id, jobId, job.quote_id, copy.id, job.quote_version_id, reason],
  );
  await tx.query("update app.quotes set status = 'draft' where id = $1", [job.quote_id]);
  return String(copy.id);
}

/**
 * Sends an unsent version the way the app does: freezes it, sets the quote to
 * sent, writes the customer's copy (with a change's reason and earlier total,
 * when it is a change) and makes a live link. Run it as the shop (withUser).
 * Unlike the app, it leaves the links of other versions alone, so a test can
 * try them.
 */
export async function sendVersion(
  tx: Db,
  versionId: string,
): Promise<{ token: string; fingerprint: string }> {
  const v = await one<{
    org_id: string;
    quote_id: string;
    price_cents: number;
    deposit_cents: number;
    fingerprint: string;
  }>(
    tx,
    "select org_id, quote_id, price_cents, deposit_cents, fingerprint from app.quote_versions where id = $1",
    [versionId],
  );
  const change = await tx.query<{ reason: string; earlier: number }>(
    `select co.reason, pv.price_cents as earlier
       from app.change_orders co
       join app.quote_versions pv on pv.org_id = co.org_id and pv.id = co.previous_version_id
      where co.quote_version_id = $1`,
    [versionId],
  );
  await tx.query("update app.quote_versions set sent_at = now() where id = $1", [versionId]);
  await tx.query("update app.quotes set status = 'sent' where id = $1", [v.quote_id]);
  await tx.query(
    `insert into app.public_quotes (org_id, quote_version_id, shop_name, quote_title, lines,
       total_cents, deposit_cents, consent_wording, fingerprint, change_reason, earlier_total_cents)
     values ($1, $2, 'Demo shop', 'Demo quote', '[{"description": "Demo line"}]'::jsonb,
       $3, $4, 'I accept this.', $5, $6, $7)`,
    [
      v.org_id,
      versionId,
      v.price_cents,
      v.deposit_cents,
      v.fingerprint,
      change.rows[0]?.reason ?? null,
      change.rows[0]?.earlier ?? null,
    ],
  );
  const token = randomToken();
  await tx.query(
    `insert into app.share_links (org_id, quote_version_id, token_hash, expires_at)
     values ($1, $2, $3, now() + interval '7 days')`,
    [v.org_id, versionId, sha256Hex(token)],
  );
  return { token, fingerprint: v.fingerprint };
}
