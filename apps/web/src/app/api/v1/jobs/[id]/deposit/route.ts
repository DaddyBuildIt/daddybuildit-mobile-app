import { z } from "zod";
import { api } from "@/server/api";
import { idOr404 } from "@/server/ids";
import { getJobDetail } from "@/server/jobs/store";
import { setDeposit } from "@/server/jobs/status";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/jobs/[id]/deposit { received: boolean, note? }  -> { job }
 *
 * `received: true` marks the deposit received now (the first time is kept if
 * it was already marked), with an optional note (at most 500 letters).
 * `received: false` takes that back and clears the note. Benchbook never takes
 * the money: the customer pays the maker's own payment link. 409 on a job with
 * no deposit, and on a closed job.
 */
export const POST = api.post({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  body: z.object({
    received: z.boolean({ error: "Say whether the deposit was received." }),
    note: z.string().trim().max(500, { error: "Keep the note under 500 letters." }).optional(),
  }),
  handler: async ({ params, body, shop, run }) => {
    const id = idOr404(params.id, "job");
    const job = await run(async (tx) => {
      await setDeposit(tx, shop.id, id, {
        received: body.received,
        note: body.note === undefined ? undefined : body.note === "" ? null : body.note,
      });
      return getJobDetail(tx, shop.id, id);
    });
    return { job };
  },
});
