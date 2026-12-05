import { api } from "@/server/api";
import { ActivityQuery, listActivity } from "@/server/activity";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/activity[?limit=20&before=<next from the last page>]
 *
 * { entries: [{ id, at, who, isYou, what }], next } newest first, for this
 * shop only. `next` is null on the last page. Read only.
 */
export const GET = api.get({
  auth: "shop",
  query: ActivityQuery,
  handler: async ({ query, shop, user, run }) => ({
    ...(await run((tx) => listActivity(tx, shop.id, user.id, query))),
  }),
});
