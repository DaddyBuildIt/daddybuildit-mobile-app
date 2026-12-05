import { z } from "zod";
import { api } from "@/server/api";
import { idOr404, notFound } from "@/server/ids";
import { customerHistory } from "@/server/numbers/customer-history";

export const dynamic = "force-dynamic";

const Params = z.object({ id: z.string().max(64) });

/**
 * GET /api/v1/customers/[id]/history
 *   -> { customer: { id, name }, history }
 *
 * `history` is the engine's answer: the customer's sent quotes (newest first,
 * each with how it ended), counts of won, lost, waiting and cancelled, their
 * closed jobs (each with what was billed and what an hour paid), the total
 * billed, and what an hour paid across all their closed jobs. Read only.
 * Another shop's customer is a plain 404.
 */
export const GET = api.get({
  auth: "shop",
  params: Params,
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "customer");
    const found = await run(async (tx) => {
      const r = await tx.query<{ id: string; name: string }>(
        "select id, name from app.customers where id = $1 and org_id = $2",
        [id, shop.id],
      );
      const customer = r.rows[0];
      if (!customer) return null;
      return { customer, history: await customerHistory(tx, shop, id) };
    });
    if (!found) throw notFound("customer");
    return found;
  },
});
