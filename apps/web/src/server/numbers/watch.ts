import "server-only";
import type { Db } from "@benchbook/db";
import { changeInCents, type WaitingChange, type WatchedJob } from "@benchbook/engine";
import { quotedStageMinutes, type StoredResult } from "@/server/jobs/progress";

/**
 * Two small reads for Today and the numbers screen. Neither adds or divides
 * anything; the engine does that (`computeNearQuoted`, `computeChangeFollowUps`).
 *
 * - Running jobs (open or in progress): the minutes quoted by stage on the
 *   version the JOB is on (`jobs.quote_version_id`, never the newest version
 *   of the quote) and each time entry still standing.
 * - Changes to a job that are out with the customer: an open change order
 *   whose version was sent. A dropped change is not open, so it never shows.
 *   Its difference is the new price less the price the job is on.
 */

export async function readRunningJobs(tx: Db, shopId: string): Promise<WatchedJob[]> {
  const jobs = await tx.query<{ id: string; engine_result: StoredResult }>(
    `select j.id, v.engine_result
       from app.jobs j
       join app.quote_versions v on v.org_id = j.org_id and v.id = j.quote_version_id
      where j.org_id = $1 and j.status in ('open', 'in_progress')
      order by j.created_at, j.id`,
    [shopId],
  );
  if (jobs.rows.length === 0) return [];
  const entries = await tx.query<{ job_id: string; stage: string; minutes: number }>(
    `select t.job_id, t.stage, t.minutes
       from app.time_entries t
       join app.jobs j on j.org_id = t.org_id and j.id = t.job_id
      where t.org_id = $1 and j.status in ('open', 'in_progress') and t.replaced_by_id is null`,
    [shopId],
  );
  const byJob = new Map<string, { stage: string; minutes: number }[]>();
  for (const e of entries.rows) {
    const list = byJob.get(e.job_id) ?? [];
    list.push({ stage: e.stage, minutes: Number(e.minutes) });
    byJob.set(e.job_id, list);
  }
  return jobs.rows.map((j) => ({
    id: j.id,
    quotedMinutesByStage: quotedStageMinutes(j.engine_result),
    loggedEntries: byJob.get(j.id) ?? [],
  }));
}

export interface WaitingChangeRow extends WaitingChange {
  title: string;
  customerName: string | null;
}

export async function readWaitingChanges(tx: Db, shopId: string): Promise<WaitingChangeRow[]> {
  const r = await tx.query<{
    id: string;
    job_id: string;
    title: string;
    customer_name: string | null;
    new_price_cents: number;
    job_price_cents: number;
    sent_ms: string;
  }>(
    `select co.id, co.job_id, q.title, c.name as customer_name,
            v.price_cents as new_price_cents, jv.price_cents as job_price_cents,
            (extract(epoch from v.sent_at) * 1000)::bigint::text as sent_ms
       from app.change_orders co
       join app.quote_versions v on v.org_id = co.org_id and v.id = co.quote_version_id
       join app.jobs j on j.org_id = co.org_id and j.id = co.job_id
       join app.quote_versions jv on jv.org_id = j.org_id and jv.id = j.quote_version_id
       join app.quotes q on q.org_id = j.org_id and q.id = j.quote_id
       left join app.customers c on c.org_id = q.org_id and c.id = q.customer_id
      where co.org_id = $1 and co.status = 'open' and v.sent_at is not null
        and j.status not in ('closed', 'cancelled')
      order by v.sent_at, co.id`,
    [shopId],
  );
  return r.rows.map((c) => ({
    id: c.id,
    jobId: c.job_id,
    title: c.title,
    customerName: c.customer_name,
    differenceCents: changeInCents(c.job_price_cents, c.new_price_cents),
    sentAtMs: Number(c.sent_ms),
  }));
}
