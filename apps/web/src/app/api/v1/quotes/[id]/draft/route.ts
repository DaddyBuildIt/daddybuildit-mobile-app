import { z } from "zod";
import { api, Reply } from "@/server/api";
import { idOr404, notFound } from "@/server/ids";
import { DraftBody } from "@/server/quotes/schema";
import { saveDraft } from "@/server/quotes/store";

export const dynamic = "force-dynamic";

/**
 * PUT /api/v1/quotes/[id]/draft
 *   { title, customerId, jobTypeId, materials, labour, extras, marginPercent,
 *     finalRounding, depositPercent, customerLines, expectedPriceCents }
 *
 * materials: [{ id, name, quantity, unit, unitCostCents, wastePercent }]
 * labour:    [{ id, stage, minutes }]            (whole minutes)
 * extras:    [{ id, name, amountCents }]
 * customerLines: [{ description, quantity?, unit? }]   (never a price)
 *
 * The client never sends a shop rate. The server builds the engine input
 * itself with the shop's CURRENT rate, prices it with the engine and compares
 * the price with `expectedPriceCents`:
 *   - equal: replaces the draft version and its lines in one transaction and
 *     answers 200 { quote } (the shape of GET /api/v1/quotes/[id]);
 *   - different (the shop rate changed in another tab, say): saves nothing and
 *     answers 409 { error: { code: "price_changed", message },
 *     current: { shopRateCents, priceCents, depositCents, costCents, profitCents } };
 *   - the newest version was sent: 409 `quote_sent`;
 *   - an engine refusal: 400 with the message next to the right field
 *     (`materials.2.quantity`, `marginPercent`, ...).
 * Another shop's quote, customer or kind of job is a plain 404.
 */
export const PUT = api.put({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  body: DraftBody,
  maxBodyBytes: 96 * 1024,
  handler: async ({ params, body, shop, run }) => {
    const id = idOr404(params.id, "quote");
    const outcome = await run((tx) => saveDraft(tx, shop.id, id, body));
    if ("missing" in outcome) throw notFound("quote");
    if ("conflict" in outcome) {
      return new Reply(409, {
        error: {
          code: "price_changed",
          message:
            "The price changed since you last looked, for example because your shop rate changed. We saved nothing. Here are the new numbers.",
        },
        current: outcome.conflict,
      });
    }
    return { quote: outcome.saved };
  },
});
