import { z } from "zod";
import { ApiError, api } from "@/server/api";
import {
  CUSTOMER_COLUMNS,
  CustomerPatchBody,
  toCustomer,
  type CustomerRow,
} from "@/server/customers";
import { idOr404, notFound } from "@/server/ids";

export const dynamic = "force-dynamic";

const Params = z.object({ id: z.string().max(64) });

/** GET /api/v1/customers/[id] -> { customer }. Another shop's id is a plain 404. */
export const GET = api.get({
  auth: "shop",
  params: Params,
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "customer");
    const row = await run(async (tx) => {
      const r = await tx.query<CustomerRow>(
        `select ${CUSTOMER_COLUMNS} from app.customers where id = $1 and org_id = $2`,
        [id, shop.id],
      );
      return r.rows[0];
    });
    if (!row) throw notFound("customer");
    return { customer: toCustomer(row) };
  },
});

/**
 * PATCH /api/v1/customers/[id] { name?, email?, phone?, note?, source? } -> { customer }
 *
 * A field left out stays as it is; a blank or null email, phone or note clears
 * it, and a null source clears it. `source` is one of the codes listed at
 * POST /api/v1/customers (anything else is 400 `invalid`).
 */
export const PATCH = api.patch({
  auth: "shop",
  params: Params,
  body: CustomerPatchBody,
  handler: async ({ params, body, shop, run }) => {
    const id = idOr404(params.id, "customer");
    const row = await run(async (tx) => {
      const r = await tx.query<CustomerRow>(
        `update app.customers
            set name = coalesce($3, name),
                email = case when $4::boolean then $5 else email end,
                phone = case when $6::boolean then $7 else phone end,
                note = case when $8::boolean then $9 else note end,
                source = case when $10::boolean then $11 else source end
          where id = $1 and org_id = $2
          returning ${CUSTOMER_COLUMNS}`,
        [
          id,
          shop.id,
          body.name ?? null,
          body.email !== undefined,
          body.email ?? null,
          body.phone !== undefined,
          body.phone ?? null,
          body.note !== undefined,
          body.note ?? null,
          body.source !== undefined,
          body.source ?? null,
        ],
      );
      return r.rows[0];
    });
    if (!row) throw notFound("customer");
    return { customer: toCustomer(row) };
  },
});

/**
 * DELETE /api/v1/customers/[id] -> { deleted: true }
 *
 * A customer with quotes is refused (409 customer_has_quotes). Note that the
 * database alone would allow it and just clear the quote's customer, so the
 * route checks for quotes itself.
 */
export const DELETE = api.delete({
  auth: "shop",
  params: Params,
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "customer");
    await run(async (tx) => {
      const found = await tx.query(
        "select 1 from app.customers where id = $1 and org_id = $2 for update",
        [id, shop.id],
      );
      if (found.rowCount === 0) throw notFound("customer");
      const quotes = await tx.query(
        "select 1 from app.quotes where customer_id = $1 and org_id = $2 limit 1",
        [id, shop.id],
      );
      if (quotes.rowCount > 0) {
        throw new ApiError(
          409,
          "customer_has_quotes",
          "This customer has quotes, so they cannot be deleted. Their quotes would lose who they were for.",
        );
      }
      await tx.query("delete from app.customers where id = $1 and org_id = $2", [id, shop.id]);
    });
    return { deleted: true };
  },
});
