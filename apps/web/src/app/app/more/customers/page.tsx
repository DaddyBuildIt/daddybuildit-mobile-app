import type { Metadata } from "next";
import { PageHeader } from "@/ui";
import { requireShop } from "@/server/context";
import { listCustomers } from "@/server/customers";
import { CustomersManager } from "./CustomersManager";

export const metadata: Metadata = { title: "Customers" };

export default async function CustomersPage() {
  const { shop, run } = await requireShop();
  const customers = await run((tx) => listCustomers(tx, shop.id, { limit: 100 }));
  return (
    <>
      <PageHeader
        title="Customers"
        subtitle="The people you quote for."
        backHref="/app/more"
        backLabel="More"
      />
      <CustomersManager initial={customers} />
    </>
  );
}
