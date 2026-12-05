import { z } from "zod";
import { api, created } from "@/server/api";
import { idOr404 } from "@/server/ids";
import { MAX_CHANGE_REASON } from "@/lib/change-orders";
import { listChanges, startChange } from "@/server/jobs/change-orders";
import { getJobDetail, jobNotFound } from "@/server/jobs/store";

export const dynamic = "force-dynamic";

const params = z.object({ id: z.string().max(64) });

/**
 * GET /api/v1/jobs/[id]/change-orders
 *   -> { changeOrders: [{ id, state, versionNo, previousVersionNo, reason,
 *                         earlierTotalCents, newTotalCents, differenceCents,
 *                         createdAt, decidedAt }] }
 *
 * The job's changes on record, newest first. `state` is draft, sent,
 * approved or dropped. A draft that was dropped was deleted, so it is not
 * listed. Another shop's job is a plain 404.
 */
export const GET = api.get({
  auth: "shop",
  params,
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "job");
    const out = await run(async (tx) => {
      const job = await tx.query("select 1 from app.jobs where id = $1 and org_id = $2", [
        id,
        shop.id,
      ]);
      if (job.rowCount === 0) return null;
      return listChanges(tx, shop.id, id);
    });
    if (!out) throw jobNotFound();
    return { changeOrders: out };
  },
});

/**
 * POST /api/v1/jobs/[id]/change-orders { reason }   (Idempotency-Key required)
 *   -> 201 { job, changeOrder, quoteId }
 *
 * "Change this job": starts a new draft version of the job's quote, copied
 * from the version the job has and repriced at the shop's current rate, with
 * the maker's reason. The maker edits it on the quote's page and sends it
 * with the usual send step (POST /api/v1/quotes/[quoteId]/send). The job
 * keeps being measured against its version until the customer approves the
 * change (or the maker marks it approved by hand); time and expenses can be
 * logged all the while.
 *
 * 409: `change_open` (the job already has a change), `job_closed`,
 * `job_cancelled`, `no_shop_rate`. 400: no reason, or one over 1000 letters.
 * Another shop's job is a plain 404. The event holds numbers only, never the reason.
 */
export const POST = api.post({
  auth: "shop",
  params,
  body: z.object({
    reason: z
      .string({ error: "Say what changed, in a few words." })
      .trim()
      .min(1, { error: "Say what changed, in a few words." })
      .max(MAX_CHANGE_REASON, {
        error: `Keep the reason under ${MAX_CHANGE_REASON} letters.`,
      }),
  }),
  idempotency: "required",
  handler: async ({ params, body, shop, run }) => {
    const id = idOr404(params.id, "job");
    const out = await run(async (tx) => {
      const started = await startChange(tx, shop.id, id, body.reason);
      const job = (await getJobDetail(tx, shop.id, id))!;
      return {
        job,
        changeOrder: job.changeOrders.find((c) => c.id === started.changeId)!,
        quoteId: job.quoteId,
      };
    });
    return created(out);
  },
});
