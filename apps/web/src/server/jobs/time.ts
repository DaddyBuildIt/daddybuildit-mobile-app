import "server-only";
import type { Db } from "@benchbook/db";
import type { TimeEntryView } from "@/lib/jobs";
import { ApiError } from "@/server/api";
import { recordEvent } from "@/server/events";
import { jobNotFound, jobStages, lockJob, requireWorkable, type LockedJob } from "./store";

/**
 * Time entries. They are only ever added: a correction is a new entry and the
 * old one is marked replaced (the database refuses any other change or a
 * delete). The phone makes `clientId` for each entry, so a resend never makes
 * a second row.
 */

interface EntryRow {
  id: string;
  job_id: string;
  stage: string;
  minutes: number;
  started_at: Date | null;
  ended_at: Date | null;
  note: string | null;
  created_at: Date;
  replaced_by_id: string | null;
  replaced_at: Date | null;
}

const COLUMNS = `id, job_id, stage, minutes, started_at, ended_at, note, created_at,
                 replaced_by_id, replaced_at`;

function view(row: EntryRow, fixesAnother = false): TimeEntryView {
  return {
    id: row.id,
    stage: row.stage,
    minutes: row.minutes,
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    endedAt: row.ended_at ? row.ended_at.toISOString() : null,
    note: row.note,
    createdAt: row.created_at.toISOString(),
    replacedById: row.replaced_by_id,
    replacedAt: row.replaced_at ? row.replaced_at.toISOString() : null,
    fixesAnother,
  };
}

/** The entry this phone-made id already made in this shop, if any. */
async function byClientId(tx: Db, shopId: string, clientId: string): Promise<EntryRow | undefined> {
  const r = await tx.query<EntryRow>(
    `select ${COLUMNS} from app.time_entries where org_id = $1 and client_id = $2`,
    [shopId, clientId],
  );
  return r.rows[0];
}

function stageProblem(): ApiError {
  return new ApiError(
    400,
    "invalid",
    "That is not one of this job's stages. Pick one from the list.",
    {
      stage: "That is not one of this job's stages. Pick one from the list.",
    },
  );
}

export interface NewEntry {
  clientId: string;
  stage: string;
  minutes: number;
  startedAt?: string;
  endedAt?: string;
  note?: string;
}

/**
 * Adds one time entry to a job. A clientId already stored answers with the
 * first row (`created: false`), whatever the job's state is now, so the
 * phone's resend always counts as sent. The first entry moves an `open` job
 * to `in_progress`. A done job still takes time (a late entry from a phone);
 * a closed or cancelled one does not.
 */
export async function addTimeEntry(
  tx: Db,
  shopId: string,
  jobId: string,
  entry: NewEntry,
): Promise<{ entry: TimeEntryView; created: boolean }> {
  const job = await lockJob(tx, shopId, jobId);
  if (!job) throw jobNotFound();
  const existing = await byClientId(tx, shopId, entry.clientId);
  if (existing) {
    if (existing.job_id !== jobId) {
      throw new ApiError(409, "already_exists", "That entry was already saved on another job.");
    }
    return { entry: view(existing), created: false };
  }
  requireWorkable(job, "time");
  if (!(await jobStages(tx, shopId, job)).includes(entry.stage)) throw stageProblem();

  const r = await tx.query<EntryRow>(
    `insert into app.time_entries (org_id, job_id, stage, minutes, started_at, ended_at, note, client_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning ${COLUMNS}`,
    [
      shopId,
      jobId,
      entry.stage,
      entry.minutes,
      entry.startedAt ?? null,
      entry.endedAt ?? null,
      entry.note ?? null,
      entry.clientId,
    ],
  );
  if (job.status === "open") {
    await tx.query("update app.jobs set status = 'in_progress' where id = $1 and org_id = $2", [
      jobId,
      shopId,
    ]);
  }
  await recordEvent(tx, shopId, "time_logged", {
    minutes: entry.minutes,
    with_timer: entry.startedAt !== undefined,
  });
  return { entry: view(r.rows[0]!), created: true };
}

export interface Correction {
  clientId: string;
  stage: string;
  minutes: number;
  note?: string;
}

/**
 * A correction: in one transaction, a new entry (0 minutes takes a mistaken
 * entry out) and `replaced_by_id` on the old one. The old entry must be on
 * this job and not already replaced.
 */
export async function replaceTimeEntry(
  tx: Db,
  shopId: string,
  jobId: string,
  oldId: string,
  fix: Correction,
): Promise<{ entry: TimeEntryView; created: boolean }> {
  const job: LockedJob | null = await lockJob(tx, shopId, jobId);
  if (!job) throw jobNotFound();
  const existing = await byClientId(tx, shopId, fix.clientId);
  if (existing) {
    if (existing.job_id !== jobId) {
      throw new ApiError(409, "already_exists", "That entry was already saved on another job.");
    }
    return { entry: view(existing, true), created: false };
  }
  requireWorkable(job, "time");
  const old = await tx.query<{ id: string; replaced_by_id: string | null }>(
    "select id, replaced_by_id from app.time_entries where id = $1 and org_id = $2 and job_id = $3 for update",
    [oldId, shopId, jobId],
  );
  if (!old.rows[0]) throw new ApiError(404, "not_found", "We could not find that time entry.");
  if (old.rows[0].replaced_by_id !== null) {
    throw new ApiError(
      409,
      "already_replaced",
      "That entry was already fixed. Fix the newer one instead.",
    );
  }
  if (!(await jobStages(tx, shopId, job)).includes(fix.stage)) throw stageProblem();

  const r = await tx.query<EntryRow>(
    `insert into app.time_entries (org_id, job_id, stage, minutes, note, client_id)
     values ($1, $2, $3, $4, $5, $6)
     returning ${COLUMNS}`,
    [shopId, jobId, fix.stage, fix.minutes, fix.note ?? null, fix.clientId],
  );
  const made = r.rows[0]!;
  await tx.query(
    "update app.time_entries set replaced_by_id = $1 where id = $2 and org_id = $3 and replaced_by_id is null",
    [made.id, oldId, shopId],
  );
  await recordEvent(tx, shopId, "time_corrected", {
    minutes: fix.minutes,
    removed: fix.minutes === 0,
  });
  return { entry: view(made, true), created: true };
}
