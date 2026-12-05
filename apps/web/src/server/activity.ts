import "server-only";
import type { Db } from "@benchbook/db";
import { z } from "zod";
import { describeActivity, type ActivityView } from "@/lib/activity";

/**
 * The shop's activity log: the database writes `audit_log` itself (who, which
 * row, which columns, never values) and the app can only read it. The app
 * writes no entries of its own: `bb_app` has no INSERT on `audit_log`, and
 * the things this slice does (an export) are already caught by the
 * database's own trigger on `exports`.
 */

/** A page cursor: the exact time (with microseconds, as text) and id of the last entry shown. */
const CURSOR =
  /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?[+-]\d{2}(?::\d{2})?)\|([0-9a-f-]{36})$/;

export const ActivityQuery = z.object({
  limit: z.coerce
    .number({ error: "The limit must be a number." })
    .int({ error: "The limit must be a whole number." })
    .min(1, { error: "The limit must be at least 1." })
    .max(50, { error: "The limit can be at most 50." })
    .default(20),
  before: z.string().regex(CURSOR, { error: "That page marker is not right." }).optional(),
});

export interface ActivityPage {
  entries: ActivityView[];
  /** Pass as `before` to get the next, older page; null when there are no more. */
  next: string | null;
}

interface Row {
  id: string;
  at: Date;
  at_text: string;
  action: string;
  table_name: string;
  changed_columns: string[];
  actor_user_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
}

export async function listActivity(
  tx: Db,
  shopId: string,
  userId: string,
  query: z.output<typeof ActivityQuery>,
): Promise<ActivityPage> {
  const cursor = query.before ? CURSOR.exec(query.before) : null;
  const r = await tx.query<Row>(
    `select a.id, a.at, a.at::text as at_text, a.action, a.table_name, a.changed_columns,
            a.actor_user_id, u.name as actor_name, u.email as actor_email
       from app.audit_log a left join app.users u on u.id = a.actor_user_id
      where a.org_id = $1
        and not (a.table_name = 'exports' and a.action = 'update')
        and ($2::timestamptz is null or (a.at, a.id) < ($2::timestamptz, $3::uuid))
      order by a.at desc, a.id desc
      limit $4`,
    [shopId, cursor?.[1] ?? null, cursor?.[2] ?? null, query.limit + 1],
  );
  const rows = r.rows.slice(0, query.limit);
  const last = rows[rows.length - 1];
  return {
    entries: rows.map((row) => ({
      id: row.id,
      at: row.at.toISOString(),
      who: row.actor_user_id
        ? (row.actor_name ?? row.actor_email ?? "A team member")
        : row.table_name === "approvals"
          ? "A customer"
          : "Benchbook",
      isYou: row.actor_user_id === userId,
      what: describeActivity(row.action, row.table_name, row.changed_columns),
    })),
    next: r.rows.length > query.limit && last ? `${last.at_text}|${last.id}` : null,
  };
}
