import { z } from "zod";
import { api } from "@/server/api";
import { idOr404 } from "@/server/ids";
import { DecideBody, decideSuggestion, kindLessons } from "@/server/suggestions";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/suggestions/[id]/decide
 *   { action: "accept" } | { action: "edit", multiplier } | { action: "dismiss" }
 *   -> { suggestion, lessons }
 *
 * Accept uses the number offered; edit uses the maker's number (0.1 to 10, up to
 * 3 places); both write that stage's multiplier on the kind of work and mark the
 * suggestion decided. Dismiss only marks it decided. Nothing here changes a
 * price or a quote. The same decision twice answers with the first (no change);
 * a different decision after one was made is 409 `already_decided`; an older
 * suggestion that a newer one replaced is 409 `replaced`. Another shop's
 * suggestion is a plain 404. Any member of the shop may decide, as any member
 * may change a kind of job.
 */
export const POST = api.post({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  body: DecideBody,
  idempotency: "optional",
  handler: async ({ params, body, shop, run }) => {
    const id = idOr404(params.id, "suggestion");
    return run(async (tx) => {
      const { suggestion } = await decideSuggestion(tx, shop.id, id, body);
      return { suggestion, lessons: await kindLessons(tx, shop.id, suggestion.kindId) };
    });
  },
});
