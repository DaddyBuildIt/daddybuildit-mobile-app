import { z } from "zod";
import { api } from "@/server/api";
import { idOr404 } from "@/server/ids";
import { kindLessons, removeMultiplier } from "@/server/suggestions";

export const dynamic = "force-dynamic";

/**
 * DELETE /api/v1/job-types/[id]/multipliers?stage=Milling -> { removed, lessons }
 *
 * Takes the multiplier off one stage of a kind of work. A stage with no
 * multiplier answers `removed: false` and changes nothing. Multipliers are
 * only ever added by deciding a suggestion (POST /api/v1/suggestions/[id]/decide);
 * the kinds-of-job routes never touch them. Another shop's kind of job is a plain 404.
 */
export const DELETE = api.delete({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  query: z.object({
    stage: z
      .string({ error: "Say which stage." })
      .min(1, { error: "Say which stage." })
      .max(40, { error: "Say which stage." }),
  }),
  handler: async ({ params, query, shop, run }) => {
    const id = idOr404(params.id, "kind of job");
    return run(async (tx) => {
      const { removed } = await removeMultiplier(tx, shop.id, id, query.stage);
      return { removed, lessons: await kindLessons(tx, shop.id, id) };
    });
  },
});
