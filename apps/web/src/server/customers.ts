import "server-only";
import type { Db } from "@benchbook/db";
import { CUSTOMER_SOURCES, type CustomerSource } from "@benchbook/engine";
import { z } from "zod";
import { CUSTOMER_LIMITS, type CustomerView } from "@/lib/customers";

/** Optional text: blank becomes null (cleared); a missing field stays undefined (left alone). */
const optionalText = (label: string, max: number) =>
  z
    .string({ error: `${label} must be text.` })
    .trim()
    .max(max, { error: `${label} can be at most ${max} characters.` })
    .nullish()
    .transform((v) => (v === undefined ? undefined : v === null || v === "" ? null : v));

const optionalEmail = optionalText("The email address", CUSTOMER_LIMITS.email).refine(
  (v) => v === undefined || v === null || z.email().safeParse(v).success,
  { error: "That does not look like an email address." },
);

const Name = z
  .string({ error: "Type the customer's name." })
  .trim()
  .min(1, { error: "Type the customer's name." })
  .max(CUSTOMER_LIMITS.name, {
    error: `The name can be at most ${CUSTOMER_LIMITS.name} characters.`,
  });

/**
 * Where the customer came from: one code from the fixed list, or null to clear
 * it. Left out, it stays as it is. Never free text.
 */
const Source = z
  .enum(CUSTOMER_SOURCES, {
    error:
      "Pick where they came from: word of mouth, repeat, website, social, marketplace, show or market, or other.",
  })
  .nullish();

export const NewCustomerBody = z.object({
  name: Name,
  email: optionalEmail,
  phone: optionalText("The phone number", CUSTOMER_LIMITS.phone),
  note: optionalText("The note", CUSTOMER_LIMITS.note),
  source: Source,
});

export const CustomerPatchBody = z
  .object({
    name: Name.optional(),
    email: optionalEmail,
    phone: optionalText("The phone number", CUSTOMER_LIMITS.phone),
    note: optionalText("The note", CUSTOMER_LIMITS.note),
    source: Source,
  })
  .refine(
    (b) =>
      b.name !== undefined ||
      b.email !== undefined ||
      b.phone !== undefined ||
      b.note !== undefined ||
      b.source !== undefined,
    { error: "Send something to change." },
  );

export const ListCustomersQuery = z.object({
  q: z.string().trim().max(80, { error: "Search for at most 80 characters." }).optional(),
  limit: z.coerce
    .number({ error: "The limit must be a number." })
    .int({ error: "The limit must be a whole number." })
    .min(1, { error: "The limit must be at least 1." })
    .max(100, { error: "The limit can be at most 100." })
    .default(50),
});

export interface CustomerRow {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  note: string | null;
  source: CustomerSource | null;
  created_at: Date;
  updated_at: Date;
}

export const CUSTOMER_COLUMNS = "id, name, email, phone, note, source, created_at, updated_at";

export function toCustomer(row: CustomerRow): CustomerView {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    note: row.note,
    source: row.source,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** Customers by name, optionally those whose name contains `q` (any case). */
export async function listCustomers(
  tx: Db,
  shopId: string,
  options: { q?: string; limit: number },
): Promise<CustomerView[]> {
  // % and _ typed by the maker are plain characters, not wildcards.
  const pattern = options.q ? `%${options.q.replace(/[\\%_]/g, "\\$&")}%` : "%";
  const r = await tx.query<CustomerRow>(
    `select ${CUSTOMER_COLUMNS} from app.customers
      where org_id = $1 and name ilike $2
      order by lower(name), created_at, id limit $3`,
    [shopId, pattern, options.limit],
  );
  return r.rows.map(toCustomer);
}
