import { api, created } from "@/server/api";
import {
  CUSTOMER_COLUMNS,
  ListCustomersQuery,
  listCustomers,
  NewCustomerBody,
  toCustomer,
  type CustomerRow,
} from "@/server/customers";
import { recordEvent } from "@/server/events";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/customers[?q=name&limit=50]
 *
 * { customers: [{ id, name, email, phone, note, source, createdAt, updatedAt }] } by name.
 * `q` finds names that contain it, any case. limit is 1 to 100 (default 50).
 */
export const GET = api.get({
  auth: "shop",
  query: ListCustomersQuery,
  handler: async ({ query, shop, run }) => ({
    customers: await run((tx) => listCustomers(tx, shop.id, query)),
  }),
});

/**
 * POST /api/v1/customers { name, email?, phone?, note?, source? } -> 201 { customer }
 *
 * `source` is where the customer came from, one of word_of_mouth, repeat,
 * website, social, marketplace, show_or_market or other (anything else is 400
 * `invalid`). Optional; null or left out is "not said".
 */
export const POST = api.post({
  auth: "shop",
  body: NewCustomerBody,
  idempotency: "optional",
  handler: async ({ body, shop, run }) => {
    const customer = await run(async (tx) => {
      const r = await tx.query<CustomerRow>(
        `insert into app.customers (org_id, name, email, phone, note, source)
         values ($1, $2, $3, $4, $5, $6) returning ${CUSTOMER_COLUMNS}`,
        [
          shop.id,
          body.name,
          body.email ?? null,
          body.phone ?? null,
          body.note ?? null,
          body.source ?? null,
        ],
      );
      // Only whether each was given, never what it says.
      await recordEvent(tx, shop.id, "customer_created", {
        has_email: body.email != null,
        has_phone: body.phone != null,
      });
      return toCustomer(r.rows[0]!);
    });
    return created({ customer });
  },
});
