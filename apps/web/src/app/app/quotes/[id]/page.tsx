import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/ui";
import { STATUS_LABEL } from "@/lib/quotes";
import { requireShop } from "@/server/context";
import { listCustomers } from "@/server/customers";
import { listJobTypes } from "@/server/job-types";
import { getSentInfo } from "@/server/quotes/sending";
import { getQuoteDetail } from "@/server/quotes/store";
import { QuoteBuilder } from "./QuoteBuilder";
import { SentQuote } from "./SentQuote";

export const metadata: Metadata = { title: "Quote" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function QuotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { shop, run } = await requireShop();
  if (!UUID.test(id)) notFound();
  const loaded = await run(async (tx) => {
    const detail = await getQuoteDetail(tx, shop.id, id);
    if (!detail) return null;
    return {
      detail,
      kinds: await listJobTypes(tx, shop.id, true),
      customers: await listCustomers(tx, shop.id, { limit: 100 }),
      sent: detail.version.isDraft ? null : await getSentInfo(tx, shop.id, id),
    };
  });
  if (!loaded) notFound();
  const { detail } = loaded;

  // Kinds the shop still offers, and the one this quote uses even if it was archived since.
  const kinds = loaded.kinds
    .filter((k) => !k.archived || k.id === detail.jobType?.id)
    .map((k) => ({
      id: k.id,
      name: k.name,
      stages: k.stages,
      stageMultipliers: k.stageMultipliers,
    }));
  const customers = loaded.customers.map((c) => ({ id: c.id, name: c.name }));
  if (detail.customer && !customers.some((c) => c.id === detail.customer!.id)) {
    customers.push({ id: detail.customer.id, name: detail.customer.name });
  }

  return (
    <>
      <PageHeader
        title="Quote"
        subtitle={
          detail.version.isDraft
            ? `Version ${detail.version.versionNo}, ${STATUS_LABEL[detail.status].toLowerCase()}. It saves as you type.`
            : `Version ${detail.version.versionNo}, ${STATUS_LABEL[detail.status].toLowerCase()}.`
        }
        backHref="/app/quotes"
        backLabel="Quotes"
      />
      {detail.version.isDraft ? (
        <QuoteBuilder detail={detail} kinds={kinds} customers={customers} />
      ) : (
        <SentQuote
          key={`${detail.status}-${detail.version.versionNo}`}
          detail={detail}
          info={loaded.sent!}
          timeZone={shop.timeZone}
        />
      )}
    </>
  );
}
