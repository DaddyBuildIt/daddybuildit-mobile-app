import { z } from "zod";
import { PERIODS } from "@/lib/numbers";
import { api } from "@/server/api";
import { shopNumbers } from "@/server/numbers";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/numbers?period=90d|year|all
 *   -> { period, shopRateCents, closedJobs, quotes, workBooked, shopRateCheck, weeks }
 *
 * What the shop's own records say, for the signed-in shop only. Read only.
 * `closedJobs` is read from the frozen close-outs, so it matches the close-out
 * screen to the cent. `period` limits closed jobs and how quotes ended; work
 * booked and the shop rate check always look at now. Any member may read it.
 */
export const GET = api.get({
  auth: "shop",
  query: z.object({
    period: z.enum(PERIODS, { error: "Use period=90d, period=year or period=all." }).default("90d"),
  }),
  handler: async ({ query, shop, run }) => await run((tx) => shopNumbers(tx, shop, query.period)),
});
