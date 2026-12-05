import { api } from "@/server/api";
import { allLessons } from "@/server/suggestions";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/suggestions
 *   -> { kinds: [{ kind: { id, name }, offers: [suggestion], notes, multipliers: [{ stage, multiplier }] }] }
 *
 * Every kind of work that has an undecided suggestion, a multiplier in use or
 * closed jobs to learn from. `offers` are undecided suggestions only (the
 * newest of each stage), each with the closed jobs behind it. `notes` says what
 * the engine left out or could not judge. Any member of the shop may read it.
 */
export const GET = api.get({
  auth: "shop",
  handler: async ({ shop, run }) => ({ kinds: await run((tx) => allLessons(tx, shop.id)) }),
});
