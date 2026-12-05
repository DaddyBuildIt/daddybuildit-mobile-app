import "server-only";
import type { Db } from "@benchbook/db";

/**
 * Limits on receipt photos: how many a job may hold, and when a photo that was
 * never attached to an expense is removed. Both are checked when a photo is
 * added (no timer process runs anywhere).
 */

/** The most receipt photos one job may hold. */
export const MAX_RECEIPT_PHOTOS_PER_JOB = 30;

/** A photo no expense uses is removed once it is this old. */
export const UNUSED_PHOTO_MAX_AGE_HOURS = 24;

/** At most this many unused photos are removed in one go, so a write stays small. */
export const UNUSED_PHOTOS_PER_SWEEP = 25;

/**
 * Deletes this shop's receipt rows that no expense uses and that are older
 * than UNUSED_PHOTO_MAX_AGE_HOURS, a small batch at a time, oldest first.
 * Returns the stored paths, so the caller can remove the bytes once its
 * transaction has committed (never before: a rollback brings the rows back).
 *
 * The `files` table does not say which job a photo was meant for, so this
 * sweeps the whole shop. That is safe: an unused photo a day old belongs to no
 * expense, whichever job it was for.
 */
export async function sweepUnusedReceipts(tx: Db, shopId: string): Promise<string[]> {
  const gone = await tx.query<{ storage_path: string }>(
    `delete from app.files
      where id in (
        select f.id from app.files f
         where f.org_id = $1 and f.kind = 'receipt'
           and f.created_at < now() - ($2::int * interval '1 hour')
           and not exists (
             select 1 from app.expenses e where e.org_id = $1 and e.receipt_file_id = f.id)
         order by f.created_at
         limit $3)
        and org_id = $1
      returning storage_path`,
    [shopId, UNUSED_PHOTO_MAX_AGE_HOURS, UNUSED_PHOTOS_PER_SWEEP],
  );
  return gone.rows.map((r) => r.storage_path);
}

/**
 * How many receipt photos count against this job: those attached to its
 * expenses, plus the shop's photos that are not attached to anything yet (at
 * most a day old once swept). The table does not link a photo to a job until
 * it is attached, so a photo waiting to be attached counts against whichever
 * job is adding one. That only ever errs on the side of fewer.
 */
export async function receiptPhotosCounted(tx: Db, shopId: string, jobId: string): Promise<number> {
  const r = await tx.query<{ n: number }>(
    `select count(*)::int as n from (
       select receipt_file_id as id from app.expenses
        where org_id = $1 and job_id = $2 and receipt_file_id is not null
       union
       select f.id from app.files f
        where f.org_id = $1 and f.kind = 'receipt'
          and not exists (
            select 1 from app.expenses e where e.org_id = $1 and e.receipt_file_id = f.id)
     ) counted`,
    [shopId, jobId],
  );
  return r.rows[0]?.n ?? 0;
}

export const receiptLimitMessage = (limit: number) =>
  `This job already has ${limit} receipt photos, which is the most we keep. Remove a photo you no longer need, then add this one.`;
