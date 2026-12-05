import { api } from "@/server/api";
import { thisWeek } from "@/server/numbers/today";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/numbers/today
 *   -> { minutesLogged, hoursLogged, waiting, followUps, finished, hourPaid }
 *
 * The small strip on Today, for the signed-in shop only. Read only, any member.
 * Hours are the last 7 days. `waiting` is every sent quote with no answer;
 * `followUps` the ones sent more than 5 whole days ago. `finished` counts jobs
 * that are done but not closed out and names the one waiting longest.
 * `hourPaid` is what an hour paid over the last 90 days of closed jobs (null
 * until one is closed), with whether that is above or below the shop rate.
 */
export const GET = api.get({
  auth: "shop",
  handler: async ({ shop, run }) => await run((tx) => thisWeek(tx, shop)),
});
