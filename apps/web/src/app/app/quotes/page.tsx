import { formatCents } from "@benchbook/engine";
import type { Metadata } from "next";
import {
  ButtonLink,
  Card,
  EmptyState,
  LinkList,
  PageHeader,
  StatusChip,
  type ChipTone,
} from "@/ui";
import { formatSavedAt } from "@/lib/format-time";
import { STATUS_LABEL, type QuoteStatus } from "@/lib/quotes";
import { requireShop } from "@/server/context";
import { currentShopRateCents, listQuotes } from "@/server/quotes/store";

export const metadata: Metadata = { title: "Quotes" };

const TONE: Record<QuoteStatus, ChipTone> = {
  draft: "neutral",
  sent: "info",
  approved: "good",
  declined: "danger",
  expired: "warn",
  cancelled: "neutral",
};

export default async function QuotesPage() {
  // Each page checks for itself: a layout does not run again on every move between tabs.
  const { shop, run } = await requireShop();
  const { quotes, rate } = await run(async (tx) => ({
    quotes: await listQuotes(tx, shop.id),
    rate: await currentShopRateCents(tx, shop.id),
  }));

  const noRate = (
    <Card title="Set your shop rate first">
      <div className="stack">
        <p>
          A quote puts a price on your time, so it needs your shop rate. It takes a minute to set.
        </p>
        <ButtonLink href="/app/more/shop-rate">Set your shop rate</ButtonLink>
      </div>
    </Card>
  );

  return (
    <>
      <PageHeader title="Quotes" subtitle="Prices you have given or are working on." />
      {rate === null ? (
        noRate
      ) : (
        <ButtonLink block href="/app/quotes/new">
          New quote
        </ButtonLink>
      )}
      {quotes.length === 0 ? (
        rate === null ? null : (
          <EmptyState title="No quotes yet">
            A quote is the price you give a customer for a job, worked out from your materials, your
            time and what you want to earn.
          </EmptyState>
        )
      ) : (
        <LinkList
          label="Quotes"
          items={quotes.map((q) => ({
            id: q.id,
            href: `/app/quotes/${q.id}`,
            label: q.title,
            detail: `${q.customerName ?? "No customer yet"}, changed ${formatSavedAt(q.updatedAt, shop.timeZone)}`,
            aside: (
              <>
                <StatusChip tone={TONE[q.status]}>{STATUS_LABEL[q.status]}</StatusChip>
                <span>{formatCents(q.priceCents)}</span>
                {q.versionNo > 1 ? <span>Version {q.versionNo}</span> : null}
              </>
            ),
          }))}
        />
      )}
    </>
  );
}
