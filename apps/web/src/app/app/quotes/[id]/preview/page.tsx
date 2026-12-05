import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ButtonLink, Card, ChangeSummary, PageHeader, QuotePaper } from "@/ui";
import { requireShop } from "@/server/context";
import { getSendState } from "@/server/quotes/sending";
import { getCustomerCopy } from "@/server/quotes/store";
import { SendPanel } from "./SendPanel";

export const metadata: Metadata = { title: "What your customer sees" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The customer's copy of the newest version: the shop, the title, the lines,
 * the price and the deposit. On a draft this is step one of sending: the
 * preview first, then "Send this quote" under it. A change to a job also
 * shows what changed, and no deposit (the job's deposit stays as it was).
 */
export default async function PreviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { shop, run } = await requireShop();
  if (!UUID.test(id)) notFound();
  const loaded = await run(async (tx) => {
    const copy = await getCustomerCopy(tx, shop.id, id);
    const state = await getSendState(tx, shop.id, id);
    return copy && state ? { copy, state } : null;
  });
  if (!loaded) notFound();
  const { copy, state } = loaded;
  const canSend = state.isDraft && state.status === "draft";

  return (
    <>
      <PageHeader
        title="What your customer sees"
        subtitle="This is the only part of your quote they will see."
        backHref={`/app/quotes/${id}`}
        backLabel="Back to the quote"
      />
      <QuotePaper
        shopName={copy.shopName}
        title={copy.title}
        lines={copy.lines}
        totalCents={copy.totalCents}
        depositCents={copy.change ? 0 : copy.depositCents}
      />
      {copy.change ? (
        <ChangeSummary
          reason={copy.change.reason}
          earlierTotalCents={copy.change.earlierTotalCents}
          newTotalCents={copy.totalCents}
        />
      ) : null}
      {canSend ? (
        <SendPanel quoteId={id} fingerprint={state.fingerprint} timeZone={shop.timeZone} />
      ) : (
        <Card>
          <div className="stack">
            <p>
              {state.isDraft
                ? "This quote is closed, so it cannot be sent."
                : "This version was sent. This is what your customer sees."}
            </p>
            <ButtonLink variant="secondary" href={`/app/quotes/${id}`}>
              Back to the quote
            </ButtonLink>
          </div>
        </Card>
      )}
    </>
  );
}
