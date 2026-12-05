import { z } from "zod";
import { api } from "@/server/api";
import { idOr404, notFound } from "@/server/ids";
import { kindNumbers } from "@/server/numbers/kind";

export const dynamic = "force-dynamic";

const Params = z.object({ id: z.string().max(64) });

/**
 * GET /api/v1/numbers/kind/[id]
 *   -> { kind, shopRateCents, jobs, jobsWithTime, hourPaidCents, versusShopRate, worstStage }
 *
 * "Jobs like this": the shop's closed jobs of one kind of work, over all time.
 * `hourPaidCents` is what an hour really paid across them (sums first, then
 * one division, as the numbers screen works it) and `worstStage` the stage that
 * ran over the most. `jobs` is 0 when none is closed, and the screens then show
 * nothing. Read only, any member. Another shop's kind, or a bad id, is a plain 404.
 */
export const GET = api.get({
  auth: "shop",
  params: Params,
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "kind of job");
    const found = await run((tx) => kindNumbers(tx, shop, id));
    if (!found) throw notFound("kind of job");
    return found;
  },
});
