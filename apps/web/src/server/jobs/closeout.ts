import "server-only";
import type { Db } from "@benchbook/db";
import { ENGINE_VERSION, type OverReason } from "@benchbook/engine";
import type { CloseoutSnapshot, CloseoutView } from "@/lib/closeout";
import { ApiError } from "@/server/api";
import { recordEvent } from "@/server/events";
import { offerSuggestions } from "@/server/suggestions";
import { lockQuote } from "@/server/quotes/sending";
import { openChangeOf, refuseWhileOpen } from "./change-orders";
import { estimateOf, loadWorkNumbers, readCloseout } from "./progress";
import { jobNotFound, lockJob } from "./store";

/**
 * Closing a job out.
 *
 * Which jobs can be closed: only a job marked `done`. Closing cannot be undone
 * and it ends all time, expenses and deposit changes, so the maker says "the
 * work is done" first (an `open` job with only expenses, or an `in_progress`
 * one, is marked done in one press, then closed). `open` and `in_progress`
 * answer 409 `not_done`; `cancelled` answers 409 `job_cancelled`.
 *
 * Closing the same job again answers with the first close-out (no second row).
 *
 * A job with a change waiting is not closed: 409 `change_open` (a draft change)
 * or `change_waiting` (sent to the customer). The maker sends it and waits, or
 * drops it, first. So the job always closes on the version it was really
 * measured against, and that version's quoted and estimated minutes are what
 * it teaches.
 *
 * In one transaction, under the quote's lock and then the job's (the order
 * the customer's approval takes them, so the two take turns): read the quote version, the time
 * entries that are not replaced and the expenses; work them with the engine;
 * write one `closeouts` row (the frozen snapshot); set the job to `closed`;
 * record an event with numbers and short codes only; then offer suggestions
 * for the quote's kind of work.
 *
 * `overReason`, when the maker gave one, is written in the same row and is
 * frozen with it (the shop has no update on close-outs). It is stored whether
 * or not the job ran over; the shop numbers count it only for a job that did.
 */
export async function closeOutJob(
  tx: Db,
  shopId: string,
  jobId: string,
  overReason: OverReason | null = null,
): Promise<{ created: boolean; closeout: CloseoutView; kindId: string | null }> {
  const quoteOf = await tx.query<{ quote_id: string }>(
    "select quote_id from app.jobs where id = $1 and org_id = $2",
    [jobId, shopId],
  );
  if (!quoteOf.rows[0] || !(await lockQuote(tx, shopId, quoteOf.rows[0].quote_id))) {
    throw jobNotFound();
  }
  const job = await lockJob(tx, shopId, jobId);
  if (!job) throw jobNotFound();

  const kind = await tx.query<{ id: string | null; name: string | null }>(
    `select t.id, t.name
       from app.quotes q
       left join app.job_types t on t.org_id = q.org_id and t.id = q.job_type_id
      where q.id = $1 and q.org_id = $2`,
    [job.quoteId, shopId],
  );
  const kindId = kind.rows[0]?.id ?? null;

  if (job.status === "closed") {
    const first = await readCloseout(tx, shopId, jobId);
    if (first) return { created: false, closeout: first, kindId };
    throw new ApiError(409, "job_closed", "This job is closed.");
  }
  if (job.status === "cancelled") {
    throw new ApiError(409, "job_cancelled", "This job was cancelled, so it cannot be closed out.");
  }
  if (job.status !== "done") {
    throw new ApiError(
      409,
      "not_done",
      "Mark the work as done first. Then you can close out the job.",
    );
  }
  refuseWhileOpen(await openChangeOf(tx, shopId, jobId), "close out the job");

  const numbers = await loadWorkNumbers(tx, shopId, jobId, job.quoteVersionId);
  // The maker's own estimate on the version the job closes on, frozen with the rest, so what
  // the job teaches never shifts later. With an input that cannot be read, the quoted minutes.
  const version = await tx.query<{ engine_input: unknown }>(
    "select engine_input from app.quote_versions where id = $1 and org_id = $2",
    [job.quoteVersionId, shopId],
  );
  const quotedByStage = Object.fromEntries(
    numbers.closeout.stages.map((s) => [s.stage, s.quotedMinutes]),
  );
  const snapshot: CloseoutSnapshot = {
    v: 2,
    ...numbers,
    kind: kindId && kind.rows[0]?.name ? { id: kindId, name: kind.rows[0].name } : null,
    rawMinutesByStage: estimateOf(version.rows[0]?.engine_input) ?? quotedByStage,
  };
  // The column cannot be empty. With no time logged it holds 0 and the snapshot keeps the truth (null).
  const perHour = numbers.closeout.profitPerHourCents ?? 0;
  await tx.query(
    `insert into app.closeouts
       (org_id, job_id, snapshot, price_cents, actual_cost_cents, profit_per_hour_cents,
        engine_version, over_reason)
     values ($1, $2, $3::jsonb, $4, $5, $6, $7, $8)`,
    [
      shopId,
      jobId,
      JSON.stringify(snapshot),
      numbers.priceCents,
      numbers.actualCostCents,
      perHour,
      ENGINE_VERSION,
      overReason,
    ],
  );
  await tx.query("update app.jobs set status = 'closed' where id = $1 and org_id = $2", [
    jobId,
    shopId,
  ]);

  const suggestions = kindId ? await offerSuggestions(tx, shopId, kindId) : null;
  await recordEvent(tx, shopId, "job_closed", {
    price_cents: numbers.priceCents,
    profit_per_hour_cents: numbers.closeout.profitPerHourCents,
    quoted_minutes: numbers.closeout.totalQuotedMinutes,
    actual_minutes: numbers.closeout.totalActualMinutes,
    stage_count: numbers.closeout.stages.length,
    has_kind: kindId !== null,
    has_over_reason: overReason !== null,
    suggestions_offered: suggestions?.offered ?? 0,
    engine_version: ENGINE_VERSION,
  });

  return { created: true, closeout: (await readCloseout(tx, shopId, jobId))!, kindId };
}
