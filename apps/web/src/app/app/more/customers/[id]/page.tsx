import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Card, PageHeader } from "@/ui";
import { sourceLabel } from "@/lib/facts";
import { requireShop } from "@/server/context";
import { CUSTOMER_COLUMNS, toCustomer, type CustomerRow } from "@/server/customers";
import { customerHistory } from "@/server/numbers/customer-history";
import { History } from "./History";

export const metadata: Metadata = { title: "Customer" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Each page checks for itself: a layout does not run again on every move between tabs.
  const { shop, run } = await requireShop();
  if (!UUID.test(id)) notFound();
  const found = await run(async (tx) => {
    const r = await tx.query<CustomerRow>(
      `select ${CUSTOMER_COLUMNS} from app.customers where id = $1 and org_id = $2`,
      [id, shop.id],
    );
    const row = r.rows[0];
    return row ? { customer: toCustomer(row), history: await customerHistory(tx, shop, id) } : null;
  });
  // Another shop's customer looks the same as one that is not there.
  if (!found) notFound();
  const { customer, history } = found;
  const contact = [customer.email, customer.phone].filter(Boolean).join(", ");
  return (
    <>
      <PageHeader
        title={customer.name}
        subtitle={contact || "A customer you quote for."}
        backHref="/app/more/customers"
        backLabel="Customers"
      />
      {sourceLabel(customer.source) ? (
        <Card title="Where they came from">
          <p>{sourceLabel(customer.source)}</p>
        </Card>
      ) : null}
      {customer.note ? (
        <Card title="Your note">
          <p>{customer.note}</p>
        </Card>
      ) : null}
      <History name={customer.name} data={history} timeZone={shop.timeZone} />
    </>
  );
}
