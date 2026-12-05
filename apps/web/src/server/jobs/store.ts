import "server-only";
import type { Db } from "@benchbook/db";
import { sumCents } from "@benchbook/engine";
import {
  jobStageKeys,
  quotedMinutesByStage,
  type ExpenseView,
  type JobDetail,
  type JobList,
  type JobListItem,
  type JobStatus,
  type ReadyQuote,
  type TimeEntryView,
} from "@/lib/jobs";
import { ApiError } from "@/server/api";
import { recordEvent } from "@/server/events";
import { listChanges } from "./change-orders";
import { currentRatePair, readCloseout, workNumbers, type StoredResult } from "./progress";

/**
 * Making a job from an approved quote, and reading jobs for the screens and
 * the API. Each function runs inside the caller's one transaction (`run`), as
 * the signed-in person, and writes and filters by the shop's id.
 */

export const jobNotFound = () => new ApiError(404, "not_found", "We could not find that job.");

/** What a write needs to know about a job. The row is locked for this transaction. */
export interface LockedJob {
  id: string;
  status: JobStatus;
  quoteId: string;
  quoteVersionId: string;
  depositCents: number;
  depositReceivedAt: Date | null;
}

/** The job row, locked, or null when it is not this shop's (or is not there). */
export async function lockJob(tx: Db, shopId: string, jobId: string): Promise<LockedJob | null> {
  const r = await tx.query<{
    id: string;
    status: JobStatus;
    quote_id: string;
    quote_version_id: string;
    deposit_cents: number;
    deposit_received_at: Date | null;
  }>(
    `select id, status, quote_id, quote_version_id, deposit_cents, deposit_received_at
       from app.jobs where id = $1 and org_id = $2 for update`,
    [jobId, shopId],
  );
  const row = r.rows[0];
  return row
    ? {
        id: row.id,
        status: row.status,
        quoteId: row.quote_id,
        quoteVersionId: row.quote_version_id,
        depositCents: row.deposit_cents,
        depositReceivedAt: row.deposit_received_at,
      }
    : null;
}

/** Refuses with a plain 409 when the job takes no more changes. `what` finishes "so no more ...". */
export function requireWorkable(job: LockedJob, what: string): void {
  if (job.status === "closed") {
    throw new ApiError(409, "job_closed", `This job is closed, so no more ${what} can be added.`);
  }
  if (job.status === "cancelled") {
    throw new ApiError(
      409,
      "job_cancelled",
      `This job was cancelled, so no more ${what} can be added.`,
    );
  }
}

interface LabourLine {
  stage: string;
  minutes: number;
}

/** The labour lines of a quote version's engine input (stage and minutes only). */
function labourOf(engineInput: unknown): LabourLine[] {
  const labour = (engineInput as { labour?: unknown } | null)?.labour;
  if (!Array.isArray(labour)) return [];
  const out: LabourLine[] = [];
  for (const line of labour as { stage?: unknown; minutes?: unknown }[]) {
    if (typeof line?.stage === "string" && typeof line.minutes === "number") {
      out.push({ stage: line.stage, minutes: line.minutes });
    }
  }
  return out;
}

/** The stage keys a job takes time on: its kind's stages, then any quoted stage the kind lacks. */
export async function jobStages(tx: Db, shopId: string, job: LockedJob): Promise<string[]> {
  const r = await tx.query<{ engine_input: unknown; stages: unknown }>(
    `select v.engine_input, t.stages
       from app.quote_versions v
       join app.quotes q on q.org_id = v.org_id and q.id = v.quote_id
       left join app.job_types t on t.org_id = q.org_id and t.id = q.job_type_id
      where v.id = $1 and v.org_id = $2`,
    [job.quoteVersionId, shopId],
  );
  const row = r.rows[0];
  const kind = Array.isArray(row?.stages)
    ? (row!.stages as unknown[]).filter((s): s is string => typeof s === "string")
    : [];
  return jobStageKeys(kind, labourOf(row?.engine_input));
}

// ---------------------------------------------------------------------------
// Starting a job
// ---------------------------------------------------------------------------

export type StartResult =
  | { kind: "started"; jobId: string }
  | { kind: "not_found" }
  | { kind: "not_approved" }
  | { kind: "job_exists"; jobId: string };

/**
 * Makes the job for an approved quote. The version is the one the customer
 * approved (the newest approval's version); a quote the maker marked
 * approved by hand has no approval row, so the newest sent version is used.
 * The deposit is copied from that version. One job per quote.
 */
export async function startJob(tx: Db, shopId: string, quoteId: string): Promise<StartResult> {
  const q = await tx.query<{ status: string }>(
    "select status from app.quotes where id = $1 and org_id = $2 for update",
    [quoteId, shopId],
  );
  if (!q.rows[0]) return { kind: "not_found" };
  const existing = await tx.query<{ id: string }>(
    "select id from app.jobs where quote_id = $1 and org_id = $2",
    [quoteId, shopId],
  );
  if (existing.rows[0]) return { kind: "job_exists", jobId: existing.rows[0].id };
  if (q.rows[0].status !== "approved") return { kind: "not_approved" };

  const approved = await tx.query<{ id: string; deposit_cents: number }>(
    `select v.id, v.deposit_cents
       from app.approvals a
       join app.quote_versions v on v.org_id = a.org_id and v.id = a.quote_version_id
      where a.org_id = $1 and v.quote_id = $2
      order by a.approved_at desc, a.id limit 1`,
    [shopId, quoteId],
  );
  let version = approved.rows[0];
  const byCustomer = version !== undefined;
  if (!version) {
    const newest = await tx.query<{ id: string; deposit_cents: number }>(
      `select id, deposit_cents from app.quote_versions
        where org_id = $1 and quote_id = $2 and sent_at is not null
        order by version_no desc limit 1`,
      [shopId, quoteId],
    );
    version = newest.rows[0];
  }
  if (!version) return { kind: "not_approved" };

  const made = await tx.query<{ id: string }>(
    `insert into app.jobs (org_id, quote_id, quote_version_id, status, deposit_cents)
     values ($1, $2, $3, 'open', $4) returning id`,
    [shopId, quoteId, version.id, version.deposit_cents],
  );
  await recordEvent(tx, shopId, "job_started", {
    customer_approved: byCustomer,
    has_deposit: version.deposit_cents > 0,
  });
  return { kind: "started", jobId: made.rows[0]!.id };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** Approved quotes with no job yet: ready to start. */
export async function listReadyQuotes(tx: Db, shopId: string): Promise<ReadyQuote[]> {
  const r = await tx.query<{
    id: string;
    title: string;
    customer_name: string | null;
    price_cents: number;
    deposit_cents: number;
  }>(
    `select q.id, q.title, c.name as customer_name, v.price_cents, v.deposit_cents
       from app.quotes q
       left join app.customers c on c.org_id = q.org_id and c.id = q.customer_id
       join lateral (
         select price_cents, deposit_cents from app.quote_versions
          where org_id = q.org_id and quote_id = q.id and sent_at is not null
          order by version_no desc limit 1
       ) v on true
      where q.org_id = $1 and q.status = 'approved'
        and not exists (select 1 from app.jobs j where j.org_id = q.org_id and j.quote_id = q.id)
      order by q.updated_at desc, q.id
      limit 50`,
    [shopId],
  );
  return r.rows.map((q) => ({
    id: q.id,
    title: q.title,
    customerName: q.customer_name,
    priceCents: q.price_cents,
    depositCents: q.deposit_cents,
  }));
}

/** Every job of the shop, grouped for the Jobs tab. Newest change first in each group. */
export async function listJobs(tx: Db, shopId: string): Promise<JobList> {
  const r = await tx.query<{
    id: string;
    status: JobStatus;
    title: string;
    customer_name: string | null;
    price_cents: number;
    logged_minutes: number;
    updated_at: Date;
    engine_input: unknown;
    kind_stages: unknown;
  }>(
    `select j.id, j.status, q.title, c.name as customer_name, v.price_cents, j.updated_at,
            v.engine_input, t.stages as kind_stages,
            coalesce((select sum(t.minutes) from app.time_entries t
                       where t.org_id = j.org_id and t.job_id = j.id and t.replaced_by_id is null),
                     0)::int as logged_minutes
       from app.jobs j
       join app.quotes q on q.org_id = j.org_id and q.id = j.quote_id
       join app.quote_versions v on v.org_id = j.org_id and v.id = j.quote_version_id
       left join app.customers c on c.org_id = q.org_id and c.id = q.customer_id
       left join app.job_types t on t.org_id = q.org_id and t.id = q.job_type_id
      where j.org_id = $1
      order by j.updated_at desc, j.id
      limit 500`,
    [shopId],
  );
  const list: JobList = { inProgress: [], readyToWork: [], done: [], closed: [], cancelled: [] };
  for (const row of r.rows) {
    const item: JobListItem = {
      id: row.id,
      title: row.title,
      customerName: row.customer_name,
      status: row.status,
      priceCents: row.price_cents,
      loggedMinutes: row.logged_minutes,
      updatedAt: row.updated_at.toISOString(),
      stages: jobStageKeys(
        Array.isArray(row.kind_stages)
          ? (row.kind_stages as unknown[]).filter((s): s is string => typeof s === "string")
          : [],
        labourOf(row.engine_input),
      ),
    };
    const group =
      row.status === "in_progress"
        ? list.inProgress
        : row.status === "open"
          ? list.readyToWork
          : row.status === "done"
            ? list.done
            : row.status === "closed"
              ? list.closed
              : list.cancelled;
    group.push(item);
  }
  return list;
}

/** Everything the job screen shows, or null when the job is not this shop's. */
export async function getJobDetail(
  tx: Db,
  shopId: string,
  jobId: string,
): Promise<JobDetail | null> {
  const r = await tx.query<{
    id: string;
    quote_id: string;
    quote_version_id: string;
    status: JobStatus;
    deposit_cents: number;
    deposit_received_at: Date | null;
    deposit_note: string | null;
    created_at: Date;
    title: string;
    customer_name: string | null;
    price_cents: number;
    version_no: number;
    engine_input: unknown;
    engine_result: StoredResult;
    kind_stages: unknown;
    payment_link: string | null;
  }>(
    `select j.id, j.quote_id, j.quote_version_id, j.status, j.deposit_cents, j.deposit_received_at,
            j.deposit_note, j.created_at, q.title, c.name as customer_name, v.price_cents, v.version_no,
            v.engine_input, v.engine_result, t.stages as kind_stages, o.payment_link
       from app.jobs j
       join app.quotes q on q.org_id = j.org_id and q.id = j.quote_id
       join app.quote_versions v on v.org_id = j.org_id and v.id = j.quote_version_id
       join app.organizations o on o.id = j.org_id
       left join app.customers c on c.org_id = q.org_id and c.id = q.customer_id
       left join app.job_types t on t.org_id = q.org_id and t.id = q.job_type_id
      where j.id = $1 and j.org_id = $2`,
    [jobId, shopId],
  );
  const job = r.rows[0];
  if (!job) return null;

  const entryRows = await tx.query<{
    id: string;
    stage: string;
    minutes: number;
    started_at: Date | null;
    ended_at: Date | null;
    note: string | null;
    created_at: Date;
    replaced_by_id: string | null;
    replaced_at: Date | null;
    fixes_another: boolean;
  }>(
    `select t.id, t.stage, t.minutes, t.started_at, t.ended_at, t.note, t.created_at,
            t.replaced_by_id, t.replaced_at,
            exists (select 1 from app.time_entries o
                     where o.org_id = t.org_id and o.replaced_by_id = t.id) as fixes_another
       from app.time_entries t
      where t.org_id = $1 and t.job_id = $2
      order by coalesce(t.ended_at, t.created_at) desc, t.created_at desc, t.id desc`,
    [shopId, jobId],
  );
  const entries: TimeEntryView[] = entryRows.rows.map((e) => ({
    id: e.id,
    stage: e.stage,
    minutes: e.minutes,
    startedAt: e.started_at ? e.started_at.toISOString() : null,
    endedAt: e.ended_at ? e.ended_at.toISOString() : null,
    note: e.note,
    createdAt: e.created_at.toISOString(),
    replacedById: e.replaced_by_id,
    replacedAt: e.replaced_at ? e.replaced_at.toISOString() : null,
    fixesAnother: e.fixes_another,
  }));

  const expenseRows = await tx.query<{
    id: string;
    kind: "material" | "extra";
    name: string;
    amount_cents: number;
    spent_on: string;
    receipt_file_id: string | null;
  }>(
    `select id, kind, name, amount_cents, spent_on::text as spent_on, receipt_file_id
       from app.expenses where org_id = $1 and job_id = $2
      order by spent_on desc, created_at desc, id desc`,
    [shopId, jobId],
  );
  const expenses: ExpenseView[] = expenseRows.rows.map((e) => ({
    id: e.id,
    kind: e.kind,
    name: e.name,
    amountCents: e.amount_cents,
    spentOn: e.spent_on,
    receiptFileId: e.receipt_file_id,
  }));

  const labour = labourOf(job.engine_input);
  const kind = Array.isArray(job.kind_stages)
    ? (job.kind_stages as unknown[]).filter((s): s is string => typeof s === "string")
    : [];
  const quoted = quotedMinutesByStage(labour);
  const logged: Record<string, number> = {};
  for (const e of entries) {
    if (e.replacedById === null) logged[e.stage] = (logged[e.stage] ?? 0) + e.minutes;
  }
  const keys = jobStageKeys(kind, labour);
  // Time on a stage that is no longer one of the job's stages still counts, so it is listed too.
  for (const stage of Object.keys(logged)) if (!keys.includes(stage)) keys.push(stage);
  const stages = keys.map((key) => ({
    key,
    quotedMinutes: quoted[key] ?? 0,
    loggedMinutes: logged[key] ?? 0,
  }));

  const materials = expenses.filter((e) => e.kind === "material").map((e) => e.amountCents);
  const extras = expenses.filter((e) => e.kind === "extra").map((e) => e.amountCents);
  const live = job.status !== "closed" && job.status !== "cancelled";

  return {
    id: job.id,
    quoteId: job.quote_id,
    versionNo: job.version_no,
    title: job.title,
    customerName: job.customer_name,
    status: job.status,
    priceCents: job.price_cents,
    depositCents: job.deposit_cents,
    depositReceivedAt: job.deposit_received_at ? job.deposit_received_at.toISOString() : null,
    depositNote: job.deposit_note,
    paymentLink: job.payment_link,
    createdAt: job.created_at.toISOString(),
    stages,
    entries,
    expenses,
    totals: {
      quotedMinutes: stages.reduce((n, s) => n + s.quotedMinutes, 0),
      loggedMinutes: stages.reduce((n, s) => n + s.loggedMinutes, 0),
      materialsCents: sumCents(materials),
      extrasCents: sumCents(extras),
    },
    progress: live
      ? workNumbers({
          priceCents: job.price_cents,
          result: job.engine_result,
          loggedMinutes: logged,
          materialsSpent: materials,
          extrasSpent: extras,
          rate: await currentRatePair(tx, shopId),
        })
      : null,
    closeout: job.status === "closed" ? await readCloseout(tx, shopId, jobId) : null,
    changeOrders: await listChanges(tx, shopId, jobId),
  };
}

/** The in-progress jobs for Today, with the minutes logged on each. */
export async function listInProgress(tx: Db, shopId: string): Promise<JobListItem[]> {
  const list = await listJobs(tx, shopId);
  return [...list.inProgress, ...list.readyToWork];
}
