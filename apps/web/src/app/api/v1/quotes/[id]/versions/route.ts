import { z } from "zod";
import { api, created } from "@/server/api";
import { idOr404, notFound } from "@/server/ids";
import { getQuoteDetail } from "@/server/quotes/store";
import { startNewVersion } from "@/server/quotes/sending";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/quotes/[id]/versions {}   (Idempotency-Key required)
 *   -> 201 { quote, linksTurnedOff }
 *
 * "Change this quote": starts a new draft version copied from the sent one,
 * repriced at the shop's current rate. The sent version is never touched.
 * The quote goes back to draft and every working link is turned off at once,
 * so the customer can never approve the version being replaced; sending the
 * new version makes a new link. Only a sent or declined quote whose newest
 * version was sent. 409 `already_draft`, `quote_closed`, `no_shop_rate`.
 */
export const POST = api.post({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  body: z.object({}).strict(),
  idempotency: "required",
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "quote");
    const out = await run(async (tx) => {
      const started = await startNewVersion(tx, shop.id, id);
      if (!started) return null;
      return {
        quote: (await getQuoteDetail(tx, shop.id, id))!,
        linksTurnedOff: started.linksTurnedOff,
      };
    });
    if (!out) throw notFound("quote");
    return created(out);
  },
});
