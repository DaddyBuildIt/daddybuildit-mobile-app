import { z } from "zod";
import { api } from "@/server/api";
import { idOr404 } from "@/server/ids";
import { getJobDetail } from "@/server/jobs/store";
import { setJobStatus } from "@/server/jobs/status";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/jobs/[id]/status { status: "in_progress" | "done" | "cancelled" }  -> { job }
 *
 * The rules (also in src/server/jobs/status.ts):
 * - `done`: the work is finished and waiting for close-out. From open or in progress.
 * - `in_progress`: a done job goes back to work.
 * - `cancelled`: from open, in progress or done. A cancelled job takes no more
 *   time or expenses and stays cancelled.
 * - `closed` is not set here (close-out, the next slice, makes it); it is a 400.
 * - A closed or cancelled job cannot change (409). The state it is already in
 *   changes nothing and is not an error.
 */
export const POST = api.post({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  body: z.object({
    status: z.enum(["in_progress", "done", "cancelled"], {
      error: "Choose in progress, done or cancelled.",
    }),
  }),
  handler: async ({ params, body, shop, run }) => {
    const id = idOr404(params.id, "job");
    const job = await run(async (tx) => {
      await setJobStatus(tx, shop.id, id, body.status);
      return getJobDetail(tx, shop.id, id);
    });
    return { job };
  },
});
