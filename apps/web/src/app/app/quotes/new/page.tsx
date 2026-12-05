import type { Metadata } from "next";
import { ButtonLink, Card, PageHeader } from "@/ui";
import { requireShop } from "@/server/context";
import { listCustomers } from "@/server/customers";
import { listJobTypes } from "@/server/job-types";
import { currentShopRateCents } from "@/server/quotes/store";
import { NewQuoteForm } from "./NewQuoteForm";

export const metadata: Metadata = { title: "New quote" };

export default async function NewQuotePage() {
  const { shop, run } = await requireShop();
  const { rate, kinds, customers } = await run(async (tx) => ({
    rate: await currentShopRateCents(tx, shop.id),
    kinds: await listJobTypes(tx, shop.id, false),
    customers: await listCustomers(tx, shop.id, { limit: 100 }),
  }));
  return (
    <>
      <PageHeader
        title="New quote"
        subtitle="Name it, and you can fill in the rest as you go."
        backHref="/app/quotes"
        backLabel="Quotes"
      />
      {rate === null ? (
        <Card title="Set your shop rate first">
          <div className="stack">
            <p>
              A quote puts a price on your time, so it needs your shop rate. It takes a minute to
              set.
            </p>
            <ButtonLink href="/app/more/shop-rate">Set your shop rate</ButtonLink>
          </div>
        </Card>
      ) : (
        <NewQuoteForm
          kinds={kinds.map((k) => ({ id: k.id, name: k.name }))}
          customers={customers.map((c) => ({ id: c.id, name: c.name }))}
        />
      )}
    </>
  );
}
