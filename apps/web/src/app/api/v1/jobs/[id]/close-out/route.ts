import { z } from "zod";
import { api, created } from "@/server/api";
import { idOr404 } from "@/server/ids";
import { closeOutJob } from "@/server/jobs/closeout";
import { getJobDetail } from "@/server/jobs/store";
import { kindLessons } from "@/server/suggestions";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/jobs/[id]/close-out {}  (Idempotency-Key required)
 *   -> 201 { job, closeout, lessons }
 *
 * Closes the job for good: works quoted against actual with the engine, stores
 * the frozen close-out, sets the job to closed, and offers suggestions for the
 * quote's kind of work (`lessons`: the offers, what the engine left out, and the
 * multipliers in use; `lessons.kind` is null for a quote with no kind of work).
 *
 * - Only a job marked done can be closed out: open and in progress are 409
 *   `not_done`, a cancelled job is 409 `job_cancelled`.
 * - Closing a job that is already closed answers 200 with the first close-out
 *   (never a second row), with a new key or the same one.
 * - Another shop's job (or an id that is not one) is a plain 404.
 * - Any member of the shop may close a job, as they may log its time.
 */
export const POST = api.post({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  body: z.object({}),
  idempotency: "required",
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "job");
    const out = await run(async (tx) => {
      const closed = await closeOutJob(tx, shop.id, id);
      return {
        created: closed.created,
        job: await getJobDetail(tx, shop.id, id),
        closeout: closed.closeout,
        lessons: await kindLessons(tx, shop.id, closed.kindId),
      };
    });
    const body = { job: out.job, closeout: out.closeout, lessons: out.lessons };
    return out.created ? created(body) : body;
  },
});
