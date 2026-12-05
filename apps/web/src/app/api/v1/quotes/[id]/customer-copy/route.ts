import { z } from "zod";
import { api } from "@/server/api";
import { idOr404, notFound } from "@/server/ids";
import { getCustomerCopy } from "@/server/quotes/store";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/quotes/[id]/customer-copy
 *
 * { copy: { shopName, title, lines: [{ description, quantity, unit }], totalCents,
 *           depositCents } }: what the customer will see, from the newest version,
 * and nothing else. Another shop's quote is a plain 404.
 */
export const GET = api.get({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "quote");
    const copy = await run((tx) => getCustomerCopy(tx, shop.id, id));
    if (!copy) throw notFound("quote");
    return { copy };
  },
});
