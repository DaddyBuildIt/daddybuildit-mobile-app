import "server-only";
import type { Db } from "@benchbook/db";
import type { JobStatus, SettableJobStatus } from "@/lib/jobs";
import { ApiError } from "@/server/api";
import { recordEvent } from "@/server/events";
import { lockQuote } from "@/server/quotes/sending";
import { openChangeOf, refuseWhileOpen } from "./change-orders";
import { jobNotFound, lockJob } from "./store";

/**
 * Moving a job between states, and the deposit.
 *
 * The rules, in plain words:
 * - A job starts `open` (ready to work). Its first time entry makes it `in_progress`.
 * - `done` means the work is finished and waiting for close-out. A job in
 *   `open` or `in_progress` can be marked `done`; a `done` job can go back to
 *   `in_progress` (more work came up).
 * - `cancelled` ends a job: from `open`, `in_progress` or `done`. A cancelled
 *   job takes no more time or expenses, and it stays cancelled.
 * - `closed` is NOT set here. Close-out (src/server/jobs/closeout.ts) makes it, and a
 *   closed job takes no more changes at all.
 * - Asking for the state a job is already in changes nothing and is not an error.
 * - A job with a change waiting is not cancelled (409 `change_open` or
 *   `change_waiting`): the maker drops the change first. Cancelling takes the
 *   quote's lock before the job's, as every change does.
 */
const ALLOWED: Record<JobStatus, SettableJobStatus[]> = {
  open: ["in_progress", "done", "cancelled"],
  in_progress: ["done", "cancelled"],
  done: ["in_progress", "cancelled"],
  closed: [],
  cancelled: [],
};

export async function setJobStatus(
  tx: Db,
  shopId: string,
  jobId: string,
  to: SettableJobStatus,
): Promise<{ from: JobStatus; changed: boolean }> {
  if (to === "cancelled") {
    const q = await tx.query<{ quote_id: string }>(
      "select quote_id from app.jobs where id = $1 and org_id = $2",
      [jobId, shopId],
    );
    if (q.rows[0]) await lockQuote(tx, shopId, q.rows[0].quote_id);
  }
  const job = await lockJob(tx, shopId, jobId);
  if (!job) throw jobNotFound();
  if (job.status === to) return { from: job.status, changed: false };
  if (job.status === "closed") {
    throw new ApiError(409, "job_closed", "This job is closed, so its state cannot change.");
  }
  if (job.status === "cancelled") {
    throw new ApiError(409, "job_cancelled", "This job was cancelled, so its state cannot change.");
  }
  if (!ALLOWED[job.status].includes(to)) {
    throw new ApiError(409, "not_allowed", "That change is not possible from where this job is.");
  }
  if (to === "cancelled") refuseWhileOpen(await openChangeOf(tx, shopId, jobId), "cancel the job");
  await tx.query("update app.jobs set status = $3 where id = $1 and org_id = $2", [
    jobId,
    shopId,
    to,
  ]);
  await recordEvent(tx, shopId, "job_status_changed", { from: job.status, to });
  return { from: job.status, changed: true };
}

/**
 * Marks the deposit received (or takes that back). Benchbook never takes the
 * money: the maker is paid through their own payment link and records it here.
 * Marking it again keeps the first time. Undo clears the time and the note. Not
 * on a closed job, whose numbers are frozen. A job with no deposit has nothing to mark.
 */
export async function setDeposit(
  tx: Db,
  shopId: string,
  jobId: string,
  input: { received: boolean; note?: string | null },
): Promise<void> {
  const job = await lockJob(tx, shopId, jobId);
  if (!job) throw jobNotFound();
  if (job.status === "closed") {
    throw new ApiError(409, "job_closed", "This job is closed, so its deposit cannot change.");
  }
  if (job.depositCents <= 0) {
    throw new ApiError(409, "no_deposit", "No deposit was asked for on this job.");
  }
  if (input.received) {
    await tx.query(
      `update app.jobs
          set deposit_received_at = coalesce(deposit_received_at, now()),
              deposit_note = case when $3::boolean then $4 else deposit_note end
        where id = $1 and org_id = $2`,
      [jobId, shopId, input.note !== undefined, input.note ?? null],
    );
  } else {
    await tx.query(
      "update app.jobs set deposit_received_at = null, deposit_note = null where id = $1 and org_id = $2",
      [jobId, shopId],
    );
  }
  await recordEvent(tx, shopId, "deposit_marked", { received: input.received });
}
