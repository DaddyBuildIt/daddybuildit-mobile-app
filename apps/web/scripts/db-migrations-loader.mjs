// Build-time fix-up for packages/db/src/migrate.ts (see docs/DECISIONS.md, 2026-12-05).
//
// migrate.ts finds its SQL files with `new URL("../migrations", import.meta.url)`.
// Turbopack reads that pattern as "bundle this file" and fails, because it is a
// folder. This loader swaps the expression for the folder's absolute path on the
// machine doing the build, which is where `next start` runs it (PGlite only; a
// hosted database is never migrated by the app). Nothing else is changed, and the
// build stops if the line ever changes, so this cannot silently go stale.
import path from "node:path";

const PATTERN = /fileURLToPath\(new URL\("\.\.\/migrations", import\.meta\.url\)\)/;

export default function dbMigrationsLoader(source) {
  if (!PATTERN.test(source)) {
    throw new Error("db-migrations-loader: the expected line in migrate.ts was not found");
  }
  const dir = path.resolve(path.dirname(this.resourcePath), "../migrations");
  return source.replace(PATTERN, JSON.stringify(dir));
}
