import "server-only";
import type { Db } from "@benchbook/db";
import { INCLUDED, LEFT_OUT, MAX_EXPORT_BYTES, MAX_EXPORT_ROWS, PAGE_ROWS } from "./export-tables";

/**
 * Builds the export document for one shop. Call it inside `run`, so row
 * security shows only that shop's rows. Tables are read in pages (by id), and
 * the work stops with `tooLarge` when the shop holds more than the limits in
 * export-tables.ts, instead of running the server out of memory.
 */

export interface ExportInput {
  shopId: string;
  shopName: string;
  timeZone: string;
  now: Date;
  /** Lower limits, for tests only. */
  limits?: { maxRows?: number; pageRows?: number };
}

export type ExportResult =
  { tooLarge: false; text: string; tableCount: number; rowCount: number } | { tooLarge: true };

const HOW_TO_READ = [
  "This file is a full copy of everything your shop has entered in Benchbook, as one JSON file. JSON is plain text that other programs can read.",
  'Under "tables" there is one list for each kind of thing, such as customers or quotes. Each entry is one row, with its field names.',
  "Money is always whole cents. A field ending in _cents is cents: 12500 means $125.00.",
  'Times are in UTC (the usual world time) and end in Z. "madeAtInShopTime" shows when this file was made in your shop\'s own time zone.',
  "Amounts such as quantities and percents are written as text, exactly as stored, so nothing is rounded.",
  'Some tables are left out on purpose, and some fields inside tables. Both are listed under "leftOut", with the reason.',
  'Files you added (receipt photos and so on) are listed under "files" but their contents are not in this file.',
];

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** The columns of one table that this person may read, minus the ones left out on purpose. */
async function columnsOf(tx: Db): Promise<Map<string, string[]>> {
  const r = await tx.query<{ table_name: string; column_name: string }>(
    `select table_name, column_name from information_schema.columns
      where table_schema = 'app' order by table_name, ordinal_position`,
  );
  const map = new Map<string, string[]>();
  for (const row of r.rows) {
    const list = map.get(row.table_name) ?? [];
    list.push(row.column_name);
    map.set(row.table_name, list);
  }
  return map;
}

function shopTime(now: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      dateStyle: "full",
      timeStyle: "long",
      timeZone,
    }).format(now);
  } catch {
    return now.toISOString();
  }
}

export async function buildExport(tx: Db, input: ExportInput): Promise<ExportResult> {
  const columns = await columnsOf(tx);
  const tables: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};
  let rows = 0;
  let bytes = 0;
  const maxRows = input.limits?.maxRows ?? MAX_EXPORT_ROWS;
  const pageRows = input.limits?.pageRows ?? PAGE_ROWS;

  for (const spec of INCLUDED) {
    const all = columns.get(spec.table);
    if (!all) throw new Error(`The export list names a table that does not exist: ${spec.table}`);
    const keep = all.filter((c) => !(spec.omit && c in spec.omit));
    const out: unknown[] = [];
    let after: string | null = null;
    for (;;) {
      let sql: string;
      if (spec.table === "organizations") {
        // The shop itself: one row, matched by its own id.
        sql = `select ${keep.map((c) => `t.${quote(c)}`).join(", ")} from app.organizations t
                where t.id = $1 and ($2::uuid is null or t.id > $2::uuid) order by t.id limit $3`;
      } else if (spec.table === "memberships") {
        // Name and email come from the people's records; nothing about how they sign in.
        sql = `select ${keep.map((c) => `t.${quote(c)}`).join(", ")},
                      u.name as person_name, u.email as person_email
                 from app.memberships t join app.users u on u.id = t.user_id
                where t.org_id = $1 and ($2::uuid is null or t.id > $2::uuid) order by t.id limit $3`;
      } else {
        sql = `select ${keep.map((c) => `t.${quote(c)}`).join(", ")} from app.${quote(spec.table)} t
                where t.org_id = $1 and ($2::uuid is null or t.id > $2::uuid) order by t.id limit $3`;
      }
      const page: { rows: Record<string, unknown>[] } = await tx.query<Record<string, unknown>>(
        sql,
        [input.shopId, after, pageRows],
      );
      for (const row of page.rows) out.push(row);
      rows += page.rows.length;
      bytes += JSON.stringify(page.rows).length;
      if (rows > maxRows || bytes > MAX_EXPORT_BYTES) return { tooLarge: true };
      if (page.rows.length < pageRows) break;
      after = page.rows[page.rows.length - 1]!.id as string;
    }
    tables[spec.table] = out;
    counts[spec.table] = out.length;
  }

  const leftOut = [
    ...LEFT_OUT.map((t) => ({ table: t.table, reason: t.reason })),
    ...INCLUDED.flatMap((t) =>
      Object.entries(t.omit ?? {}).map(([column, reason]) => ({
        table: t.table,
        column,
        reason,
      })),
    ),
  ];

  const document = {
    what: "Benchbook export: everything this shop has entered",
    formatVersion: 1,
    shopName: input.shopName,
    madeAt: input.now.toISOString(),
    madeAtInShopTime: shopTime(input.now, input.timeZone),
    shopTimeZone: input.timeZone,
    howToRead: HOW_TO_READ,
    rowCounts: counts,
    tableNotes: Object.fromEntries(INCLUDED.map((t) => [t.table, t.about])),
    leftOut,
    tables,
  };
  const text = JSON.stringify(document, null, 2);
  if (text.length > MAX_EXPORT_BYTES) return { tooLarge: true };
  return { tooLarge: false, text, tableCount: INCLUDED.length, rowCount: rows };
}
