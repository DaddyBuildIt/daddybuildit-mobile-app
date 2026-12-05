import "server-only";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { createPgDb, createPgliteDb, migrate, type DbConnection } from "@benchbook/db";
import { getConfig } from "./config";

/**
 * One database connection per server process, opened on first use.
 *
 * - PGlite (no DATABASE_URL): the folder in BB_DATA_DIR, migrated on first
 *   use. Good for this machine and the browser tests.
 * - Postgres (DATABASE_URL): a pool, never migrated from here. Migrating a
 *   hosted database is a release step.
 *
 * The connection is kept on globalThis, so Next's development reloads and
 * its separate route bundles all share one, and PGlite's folder is never
 * opened twice.
 *
 * Application code never queries this directly: use the request context
 * (`requireShop().run(...)`) or the sign-in functions, which go through
 * withUser / withAuth so row security always applies.
 */

const KEY = Symbol.for("benchbook.db");
type Holder = { [KEY]?: Promise<DbConnection> };

async function open(): Promise<DbConnection> {
  const config = getConfig();
  if (config.db.kind === "pg") return createPgDb(config.db.url);
  const dir = path.resolve(config.db.dataDir);
  mkdirSync(dir, { recursive: true });
  const db = await createPgliteDb({ dataDir: dir });
  await migrate(db);
  return db;
}

/** The shared connection of this server process. */
export function getDb(): Promise<DbConnection> {
  const g = globalThis as Holder;
  if (!g[KEY]) {
    g[KEY] = open().catch((error: unknown) => {
      // Let the next request try again rather than keep a failed promise.
      g[KEY] = undefined;
      throw error;
    });
  }
  return g[KEY];
}

/** Tests only: use this connection (or clear it with undefined). */
export function setDbForTests(db: DbConnection | undefined): void {
  const g = globalThis as Holder;
  g[KEY] = db ? Promise.resolve(db) : undefined;
}
