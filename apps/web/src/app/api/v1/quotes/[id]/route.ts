import { z } from "zod";
import { api } from "@/server/api";
import { idOr404, notFound } from "@/server/ids";
import { deleteQuote, getQuoteDetail } from "@/server/quotes/store";

export const dynamic = "force-dynamic";

const Params = z.object({ id: z.string().max(64) });

/**
 * GET /api/v1/quotes/[id]
 *
 * { quote: { id, title, status, customer: { id, name } | null,
 *            jobType: { id, name, stages, stageMultipliers } | null, createdAt, updatedAt,
 *            version: { id, versionNo, isDraft, sentAt, engineVersion,
 *                       input (the exact engine input), result (the engine's full result,
 *                       with its working), customerLines: [{ description, quantity, unit }],
 *                       createdAt },
 *            earlierVersions: [{ versionNo, priceCents, depositCents, sentAt, createdAt }],
 *            shopRateCents: the shop's current rate, what the draft would be priced at now,
 *            jobId, change,
 *            lostReason: why the customer said no (a declined quote), or null,
 *            opened: { linkCreatedAt, firstOpenedAt, lastOpenedAt, timesOpened } for the
 *                    current link (the newest one made for a version that counts), or null
 *                    when there is no link. timesOpened 0 is "not opened yet" } }
 *
 * Another shop's quote is a plain 404.
 */
export const GET = api.get({
  auth: "shop",
  params: Params,
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "quote");
    const quote = await run((tx) => getQuoteDetail(tx, shop.id, id));
    if (!quote) throw notFound("quote");
    return { quote };
  },
});

/**
 * DELETE /api/v1/quotes/[id] -> { deleted: true }
 *
 * Only a quote that has never been sent; a sent one is 409 `quote_sent`.
 */
export const DELETE = api.delete({
  auth: "shop",
  params: Params,
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "quote");
    const done = await run((tx) => deleteQuote(tx, shop.id, id));
    if (!done) throw notFound("quote");
    return { deleted: true };
  },
});
