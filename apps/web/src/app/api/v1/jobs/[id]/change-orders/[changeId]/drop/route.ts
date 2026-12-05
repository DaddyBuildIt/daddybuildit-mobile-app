import { z } from "zod";
import { api } from "@/server/api";
import { idOr404 } from "@/server/ids";
import { dropChange } from "@/server/jobs/change-orders";
import { getJobDetail } from "@/server/jobs/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/jobs/[id]/change-orders/[changeId]/drop {}   (Idempotency-Key required)
 *   -> 200 { job, dropped: { wasSent } }
 *
 * Drops the job's open change. A draft is deleted with its version. A sent
 * one has its links turned off and stays on record as dropped: the customer
 * can never approve it and it can never get a new link. Either way the quote
 * is approved again, on the version the job has, and the job is measured as
 * before.
 *
 * Dropping a change that is already dropped answers the same, changing
 * nothing. 409 `change_approved`: an approved change is part of the job.
 * Another shop's job, or a change that is not this job's (or a dropped draft,
 * which is gone), is a plain 404.
 */
export const POST = api.post({
  auth: "shop",
  params: z.object({ id: z.string().max(64), changeId: z.string().max(64) }),
  body: z.object({}).strict(),
  idempotency: "required",
  handler: async ({ params, shop, run }) => {
    const jobId = idOr404(params.id, "job");
    const changeId = idOr404(params.changeId, "change");
    return run(async (tx) => {
      const dropped = await dropChange(tx, shop.id, jobId, changeId);
      return {
        job: (await getJobDetail(tx, shop.id, jobId))!,
        dropped: { wasSent: dropped.wasSent },
      };
    });
  },
});
