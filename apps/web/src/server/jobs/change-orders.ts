import "server-only";
import type { Db } from "@benchbook/db";
import { changeInCents, type QuoteInput } from "@benchbook/engine";
import type { ChangeOrderView, ChangeState } from "@/lib/change-orders";
import type { CustomerLine } from "@/lib/quotes";
import { ApiError } from "@/server/api";
import { recordEvent } from "@/server/events";
import { lockQuote, revokeLinks } from "@/server/quotes/sending";
import { currentShopRateCents, insertVersion, noShopRate, priceInput } from "@/server/quotes/store";
import { jobNotFound, lockJob, type LockedJob } from "./store";

/**
 * Changes to a job: a change order row plus a new version of the job's own
 * quote (packages/db README, "Changes to a job").
 *
 * - The job is measured against `jobs.quote_version_id` until the change is
 *   approved. Time and expenses can be logged all the while.
 * - Approval comes from the customer (the database's approve function moves
 *   the job in the same transaction) or by hand ("They said yes in person" on
 *   the quote, which moves it the same way). Either way it happens once.
 * - One open change per job; a closed or cancelled job takes none.
 * - Dropping a draft deletes its version (and so its change order). Dropping
 *   a sent one turns its links off and marks it dropped; it stays on record and
 *   can never be approved or get a link. Either way the quote is approved
 *   again, on the version the job has.
 *
 * Every write here takes the quote's lock first, then the job's, the same
 * order as the customer's approval, so the two always take turns.
 */

const changeNotFound = () =>
  new ApiError(404, "not_found", "We could not find that change to this job.");

/** The job's quote id without a lock, then the quote's lock, then the job's. */
async function lockQuoteThenJob(tx: Db, shopId: string, jobId: string): Promise<LockedJob> {
  const found = await tx.query<{ quote_id: string }>(
    "select quote_id from app.jobs where id = $1 and org_id = $2",
    [jobId, shopId],
  );
  const quoteId = found.rows[0]?.quote_id;
  if (!quoteId) throw jobNotFound();
  if (!(await lockQuote(tx, shopId, quoteId))) throw jobNotFound();
  const job = await lockJob(tx, shopId, jobId);
  if (!job) throw jobNotFound();
  return job;
}

interface OpenChange {
  id: string;
  versionId: string;
  versionNo: number;
  sent: boolean;
}

/** The job's open change (a draft or sent), if it has one. */
export async function openChangeOf(
  tx: Db,
  shopId: string,
  jobId: string,
): Promise<OpenChange | null> {
  const r = await tx.query<{
    id: string;
    quote_version_id: string;
    version_no: number;
    sent_at: Date | null;
  }>(
    `select co.id, co.quote_version_id, v.version_no, v.sent_at
       from app.change_orders co
       join app.quote_versions v on v.org_id = co.org_id and v.id = co.quote_version_id
      where co.org_id = $1 and co.job_id = $2 and co.status = 'open'`,
    [shopId, jobId],
  );
  const row = r.rows[0];
  return row
    ? {
        id: row.id,
        versionId: row.quote_version_id,
        versionNo: row.version_no,
        sent: row.sent_at !== null,
      }
    : null;
}

/** Refuses with a plain 409 while the job has a change waiting. `what` finishes "before you ...". */
export function refuseWhileOpen(change: OpenChange | null, what: string): void {
  if (!change) return;
  if (change.sent) {
    throw new ApiError(
      409,
      "change_waiting",
      `A change to this job is waiting on your customer. Wait for their answer, or drop the change, before you ${what}.`,
    );
  }
  throw new ApiError(
    409,
    "change_open",
    `This job has a change you have not sent. Send it or drop it before you ${what}.`,
  );
}

/**
 * Starts a change: a new draft version copied from the version the job has,
 * repriced at the shop's current rate, with its change order. The quote goes
 * back to draft so the maker edits the change like any draft, and sends it
 * with the usual send step. The job and its version do not change.
 */
export async function startChange(
  tx: Db,
  shopId: string,
  jobId: string,
  reason: string,
): Promise<{ changeId: string; versionNo: number }> {
  const job = await lockQuoteThenJob(tx, shopId, jobId);
  if (job.status === "closed") {
    throw new ApiError(409, "job_closed", "This job is closed, so it cannot be changed.");
  }
  if (job.status === "cancelled") {
    throw new ApiError(409, "job_cancelled", "This job was cancelled, so it cannot be changed.");
  }
  const open = await openChangeOf(tx, shopId, jobId);
  if (open) {
    throw new ApiError(
      409,
      "change_open",
      open.sent
        ? "A change to this job is already waiting on your customer. Wait for their answer, or drop it, before you start another."
        : "This job already has a change you have not sent. Finish it or drop it before you start another.",
    );
  }
  const rate = await currentShopRateCents(tx, shopId);
  if (rate === null) throw noShopRate();

  const from = await tx.query<{
    title: string;
    engine_input: QuoteInput;
    customer_lines: CustomerLine[];
    version_no: number;
  }>(
    `select q.title, v.engine_input, v.customer_lines, v.version_no
       from app.quote_versions v join app.quotes q on q.org_id = v.org_id and q.id = v.quote_id
      where v.id = $1 and v.org_id = $2`,
    [job.quoteVersionId, shopId],
  );
  const base = from.rows[0]!;
  const priced = priceInput({ ...base.engine_input, shopRateCents: rate });
  const versionId = await insertVersion(
    tx,
    shopId,
    job.quoteId,
    base.title,
    base.customer_lines,
    priced,
  );
  const made = await tx.query<{ id: string; version_no: number }>(
    `insert into app.change_orders (org_id, job_id, quote_id, quote_version_id, previous_version_id, reason)
     values ($1, $2, $3, $4, $5, $6)
     returning id, (select version_no from app.quote_versions where id = $4) as version_no`,
    [shopId, jobId, job.quoteId, versionId, job.quoteVersionId, reason],
  );
  await tx.query("update app.quotes set status = 'draft' where id = $1 and org_id = $2", [
    job.quoteId,
    shopId,
  ]);
  const versionNo = made.rows[0]!.version_no;
  await recordEvent(tx, shopId, "change_order_started", {
    version_no: versionNo,
    repriced: rate !== base.engine_input.shopRateCents,
    job_status: job.status,
  });
  return { changeId: made.rows[0]!.id, versionNo };
}

/**
 * Drops the job's open change. A draft is deleted with its version; a sent
 * one has its links turned off and is marked dropped. Either way the quote is
 * approved again, on the version the job has. Dropping a change that is
 * already dropped changes nothing. An approved change cannot be dropped.
 */
export async function dropChange(
  tx: Db,
  shopId: string,
  jobId: string,
  changeId: string,
): Promise<{ wasSent: boolean; changed: boolean }> {
  const job = await lockQuoteThenJob(tx, shopId, jobId);
  const r = await tx.query<{
    status: "open" | "approved" | "dropped";
    quote_version_id: string;
    version_no: number;
    sent_at: Date | null;
  }>(
    `select co.status, co.quote_version_id, v.version_no, v.sent_at
       from app.change_orders co
       join app.quote_versions v on v.org_id = co.org_id and v.id = co.quote_version_id
      where co.id = $1 and co.org_id = $2 and co.job_id = $3`,
    [changeId, shopId, jobId],
  );
  const change = r.rows[0];
  if (!change) throw changeNotFound();
  if (change.status === "dropped") return { wasSent: true, changed: false };
  if (change.status === "approved") {
    throw new ApiError(
      409,
      "change_approved",
      "This change was approved, so it is part of the job now and cannot be dropped.",
    );
  }

  const wasSent = change.sent_at !== null;
  if (wasSent) {
    // Every working link of the quote is to this version now (sending it turned the others off).
    await revokeLinks(tx, shopId, job.quoteId);
    await tx.query(
      "update app.change_orders set status = 'dropped' where id = $1 and org_id = $2",
      [changeId, shopId],
    );
  } else {
    // The change order goes with its version.
    await tx.query("delete from app.quote_versions where id = $1 and org_id = $2", [
      change.quote_version_id,
      shopId,
    ]);
  }
  await tx.query("update app.quotes set status = 'approved' where id = $1 and org_id = $2", [
    job.quoteId,
    shopId,
  ]);
  await recordEvent(tx, shopId, "change_order_dropped", {
    version_no: change.version_no,
    was_sent: wasSent,
  });
  return { wasSent, changed: true };
}

/** Every change to the job that is on record, newest first. A dropped draft is not (it was deleted). */
export async function listChanges(
  tx: Db,
  shopId: string,
  jobId: string,
): Promise<ChangeOrderView[]> {
  const r = await tx.query<{
    id: string;
    status: "open" | "approved" | "dropped";
    sent_at: Date | null;
    version_no: number;
    previous_version_no: number;
    reason: string;
    earlier_total_cents: number;
    new_total_cents: number;
    created_at: Date;
    decided_at: Date | null;
  }>(
    `select co.id, co.status, v.sent_at, v.version_no, pv.version_no as previous_version_no,
            co.reason, pv.price_cents as earlier_total_cents, v.price_cents as new_total_cents,
            co.created_at, co.decided_at
       from app.change_orders co
       join app.quote_versions v on v.org_id = co.org_id and v.id = co.quote_version_id
       join app.quote_versions pv on pv.org_id = co.org_id and pv.id = co.previous_version_id
      where co.org_id = $1 and co.job_id = $2
      order by v.version_no desc`,
    [shopId, jobId],
  );
  return r.rows.map((row) => {
    const state: ChangeState =
      row.status === "open" ? (row.sent_at === null ? "draft" : "sent") : row.status;
    return {
      id: row.id,
      state,
      versionNo: row.version_no,
      previousVersionNo: row.previous_version_no,
      reason: row.reason,
      earlierTotalCents: row.earlier_total_cents,
      newTotalCents: row.new_total_cents,
      differenceCents: changeInCents(row.earlier_total_cents, row.new_total_cents),
      createdAt: row.created_at.toISOString(),
      decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
    };
  });
}
