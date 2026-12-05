import { z } from "zod";
import { api } from "@/server/api";
import { idOr404, notFound } from "@/server/ids";
import { getQuoteDetail } from "@/server/quotes/store";
import { closeByHand, getSentInfo } from "@/server/quotes/sending";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/quotes/[id]/close { outcome: "approved" | "declined" | "cancelled" }
 *   -> { quote, sent: { sentAt, links, approval, closedByHand, hasJob } }
 *
 * Settles a sent quote by hand. "approved": the customer said yes in person
 * (the status changes; no customer approval is recorded, because only the
 * customer can make one; the database's audit log keeps who and when; the
 * links keep working). "declined": the customer said no (links turned off).
 * "cancelled": the shop withdraws it (links turned off; not once a job was
 * started). 409 `quote_not_sent`, `quote_not_open`, `quote_closed`, `has_job`.
 */
export const POST = api.post({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  body: z.object({
    outcome: z.enum(["approved", "declined", "cancelled"], {
      error: "Pick approved, declined or cancelled.",
    }),
  }),
  idempotency: "optional",
  handler: async ({ params, body, shop, run }) => {
    const id = idOr404(params.id, "quote");
    const out = await run(async (tx) => {
      const done = await closeByHand(tx, shop.id, id, body.outcome);
      if (!done) return null;
      return {
        quote: (await getQuoteDetail(tx, shop.id, id))!,
        sent: await getSentInfo(tx, shop.id, id),
      };
    });
    if (!out) throw notFound("quote");
    return out;
  },
});
