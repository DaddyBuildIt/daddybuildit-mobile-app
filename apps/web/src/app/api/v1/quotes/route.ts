import { api, created } from "@/server/api";
import { createQuote, listQuotes } from "@/server/quotes/store";
import { ListQuotesQuery, NewQuoteBody } from "@/server/quotes/schema";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/quotes[?status=draft]
 *
 * { quotes: [{ id, title, status, customerName, priceCents, depositCents, versionNo,
 *              updatedAt }] }, newest quote first. The price and deposit are the newest
 * version's. `status` is one of draft, sent, approved, declined, expired, cancelled.
 */
export const GET = api.get({
  auth: "shop",
  query: ListQuotesQuery,
  handler: async ({ query, shop, run }) => ({
    quotes: await run((tx) => listQuotes(tx, shop.id, query.status)),
  }),
});

/**
 * POST /api/v1/quotes { title, customerId?, jobTypeId? } -> 201 { quote }
 *
 * Makes the quote and its version 1 as a draft, priced by the engine at the shop's
 * current rate: the kind of job's stages as labour lines at 0 minutes, the shop's
 * default margin and deposit, no final rounding. 409 `no_shop_rate` when the shop
 * has no shop rate yet. `quote` has the shape of GET /api/v1/quotes/[id].
 */
export const POST = api.post({
  auth: "shop",
  body: NewQuoteBody,
  idempotency: "optional",
  handler: async ({ body, shop, run }) => {
    const quote = await run((tx) => createQuote(tx, shop.id, body));
    return created({ quote });
  },
});
