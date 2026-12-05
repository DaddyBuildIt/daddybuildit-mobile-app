import "server-only";
import type { Db } from "@benchbook/db";
import type { BookedJob } from "@benchbook/engine";

/**
 * What is booked: the open and in-progress jobs (quoted minutes from the
 * approved version, minutes logged, price, deposit the maker marked received)
 * and approved quotes with no job yet. Minutes are whole; a quote's stored
 * stage minutes are summed in the query and handed to the engine as they are.
 */

const QUOTED_MINUTES = (resultColumn: string) =>
  `coalesce((select sum((e->>'minutes')::numeric)
               from jsonb_array_elements(coalesce(${resultColumn}->'labourByStage', '[]'::jsonb)) e), 0)::bigint`;

export async function readBookedJobs(
  tx: Db,
  shopId: string,
  statuses: readonly ("open" | "in_progress" | "done")[] = ["open", "in_progress"],
): Promise<BookedJob[]> {
  const r = await tx.query<{
    quoted: string;
    logged: string;
    price_cents: number;
    deposit_received_cents: number;
  }>(
    `select ${QUOTED_MINUTES("v.engine_result")}::text as quoted,
            coalesce((select sum(t.minutes) from app.time_entries t
                       where t.org_id = j.org_id and t.job_id = j.id and t.replaced_by_id is null),
                     0)::bigint::text as logged,
            v.price_cents,
            case when j.deposit_received_at is not null then j.deposit_cents else 0 end
              as deposit_received_cents
       from app.jobs j
       join app.quote_versions v on v.org_id = j.org_id and v.id = j.quote_version_id
      where j.org_id = $1 and j.status = any($2::text[])
      order by j.created_at, j.id`,
    [shopId, [...statuses]],
  );
  return r.rows.map((j) => ({
    quotedMinutes: Number(j.quoted),
    loggedMinutes: Number(j.logged),
    priceCents: j.price_cents,
    depositReceivedCents: j.deposit_received_cents,
  }));
}

/** The quoted minutes of each approved quote that has no job yet (its newest sent version). */
export async function readApprovedMinutes(tx: Db, shopId: string): Promise<number[]> {
  const r = await tx.query<{ quoted: string }>(
    `select ${QUOTED_MINUTES("v.engine_result")}::text as quoted
       from app.quotes q
       join lateral (
         select engine_result from app.quote_versions
          where org_id = q.org_id and quote_id = q.id and sent_at is not null
          order by version_no desc limit 1
       ) v on true
      where q.org_id = $1 and q.status = 'approved'
        and not exists (select 1 from app.jobs j where j.org_id = q.org_id and j.quote_id = q.id)
      order by q.id`,
    [shopId],
  );
  return r.rows.map((q) => Number(q.quoted));
}

/**
 * Minutes logged in each of the last `weeks` weeks, newest week first. A week is
 * 7 days counted back from now, so no time zone is needed. Time counts from when
 * it was started, or when it was added when it has no start. Corrected entries
 * are left out, as everywhere else.
 */
export async function readWeeklyMinutes(tx: Db, shopId: string, weeks: number): Promise<number[]> {
  const r = await tx.query<{ week: number; minutes: string }>(
    `select floor(extract(epoch from now() - coalesce(t.started_at, t.created_at)) / 604800)::int as week,
            sum(t.minutes)::bigint::text as minutes
       from app.time_entries t
      where t.org_id = $1 and t.replaced_by_id is null
        and coalesce(t.started_at, t.created_at) <= now()
        and coalesce(t.started_at, t.created_at) > now() - make_interval(weeks => $2::int)
      group by 1`,
    [shopId, weeks],
  );
  const out = new Array<number>(weeks).fill(0);
  for (const row of r.rows)
    if (row.week >= 0 && row.week < weeks) out[row.week] = Number(row.minutes);
  return out;
}

/**
 * Jobs that are done but not closed out yet, the one finished longest ago first
 * (its status last changed then), so the first is the one to close out first.
 */
export async function readFinishedJobIds(tx: Db, shopId: string): Promise<string[]> {
  const r = await tx.query<{ id: string }>(
    "select id from app.jobs where org_id = $1 and status = 'done' order by updated_at, id",
    [shopId],
  );
  return r.rows.map((j) => j.id);
}
