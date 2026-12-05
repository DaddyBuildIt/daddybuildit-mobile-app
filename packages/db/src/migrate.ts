import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "./db";
import { sha256Hex } from "./hash";

/** The folder holding the numbered SQL files. */
export const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations", import.meta.url));

/** A migration file name: four digits, an underscore, lower-case words. */
export const MIGRATION_NAME = /^\d{4}_[a-z0-9_]+\.sql$/;

export interface Migration {
  name: string;
  sql: string;
  checksum: string;
}

/** The migration files in the order they run. */
export function listMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => {
      if (!MIGRATION_NAME.test(name)) {
        throw new Error(`migration file ${name} is not named like 0001_what_it_does.sql`);
      }
      const sql = readFileSync(path.join(dir, name), "utf8");
      return { name, sql, checksum: sha256Hex(sql) };
    });
}

export interface MigrateResult {
  /** Files applied by this call. */
  applied: string[];
  /** Files that were already applied before. */
  skipped: string[];
}

/**
 * Applies every migration not yet applied, in order, each in its own
 * transaction, and records it in bb_meta.applied_migrations. Safe to run any
 * number of times. Refuses to go on if an applied file has since changed.
 */
export async function migrate(db: Db, options: { dir?: string } = {}): Promise<MigrateResult> {
  const migrations = listMigrations(options.dir);
  await db.exec(`
    create schema if not exists bb_meta;
    revoke all on schema bb_meta from public;
    create table if not exists bb_meta.applied_migrations (
      name text primary key,
      checksum text not null,
      applied_at timestamptz not null default now()
    );
    comment on table bb_meta.applied_migrations is
      'Which files in packages/db/migrations have been applied, with a SHA-256 of each. Personal data: no.';
  `);
  const result: MigrateResult = { applied: [], skipped: [] };
  for (const m of migrations) {
    await db.tx(async (tx) => {
      // One migrator at a time, even with several processes.
      await tx.query("select pg_advisory_xact_lock(7349215501)");
      const done = await tx.query<{ checksum: string }>(
        "select checksum from bb_meta.applied_migrations where name = $1",
        [m.name],
      );
      const row = done.rows[0];
      if (row) {
        if (row.checksum !== m.checksum) {
          throw new Error(
            `migration ${m.name} was changed after it was applied; add a new migration instead`,
          );
        }
        result.skipped.push(m.name);
        return;
      }
      // On Postgres 16 and newer, a login that may create roles but is not a
      // superuser (what a hosted database gives you) may not act as a role it
      // has just created, or use what that role owns, unless it asks for that
      // when creating it. The first migration creates bb_owner, gives it the
      // app schema and then runs as it, so ask here, for this transaction only.
      await tx.query(
        `select set_config('createrole_self_grant', 'set, inherit', true)
          where current_setting('server_version_num')::int >= 160000`,
      );
      await tx.exec(m.sql);
      await tx.query("reset role");
      await tx.query("insert into bb_meta.applied_migrations (name, checksum) values ($1, $2)", [
        m.name,
        m.checksum,
      ]);
      result.applied.push(m.name);
    });
  }
  return result;
}
