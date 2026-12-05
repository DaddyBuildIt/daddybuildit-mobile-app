import { api } from "@/server/api";
import { getPlan, planSettings } from "@/server/plan";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/plan
 *   -> { plan: { state, closedJobs, freeLimit, priceCents, enforced } }
 *
 * Where the shop stands. `state` is `free` (fewer closed jobs than
 * `freeLimit`), `limit_reached` (the limit is reached and there is no live
 * subscription) or `subscribed`. `closedJobs` is counted from close-outs.
 * `enforced` false means nothing is refused, whatever the state. Nothing here
 * changes data, and nothing is charged: paying is not open yet.
 */
export const GET = api.get({
  auth: "shop",
  handler: async ({ req, shop, run }) => ({
    plan: await run((tx) =>
      getPlan(tx, shop.id, planSettings(undefined, req.headers.get("cookie"))),
    ),
  }),
});
