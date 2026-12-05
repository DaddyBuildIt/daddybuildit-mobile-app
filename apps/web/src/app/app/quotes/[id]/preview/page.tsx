import { formatCents } from "@benchbook/engine";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ButtonLink, Card, PageHeader } from "@/ui";
import { requireShop } from "@/server/context";
import { getCustomerCopy } from "@/server/quotes/store";

export const metadata: Metadata = { title: "What your customer sees" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The customer's copy of the newest version: the shop, the title, the lines, the price and the deposit. */
export default async function PreviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { shop, run } = await requireShop();
  if (!UUID.test(id)) notFound();
  const copy = await run((tx) => getCustomerCopy(tx, shop.id, id));
  if (!copy) notFound();
  return (
    <>
      <PageHeader
        title="What your customer sees"
        subtitle="This is the only part of your quote they will see."
        backHref={`/app/quotes/${id}`}
        backLabel="Back to the quote"
      />
      <article className="bb-paper" aria-label="The customer's quote">
        <p className="bb-paper__shop">{copy.shopName}</p>
        <h2 className="bb-break">{copy.title}</h2>
        <ul className="bb-paper__lines">
          {copy.lines.map((line, i) => (
            <li key={i} className="bb-break">
              {line.quantity !== null || line.unit ? (
                <span className="bb-paper__qty">
                  {[line.quantity, line.unit].filter((v) => v !== null && v !== "").join(" ")}
                </span>
              ) : null}
              <span>{line.description}</span>
            </li>
          ))}
        </ul>
        <dl className="bb-paper__totals">
          <div>
            <dt>Price</dt>
            <dd>{formatCents(copy.totalCents)}</dd>
          </div>
          {copy.depositCents > 0 ? (
            <div>
              <dt>Deposit to start</dt>
              <dd>{formatCents(copy.depositCents)}</dd>
            </div>
          ) : null}
        </dl>
      </article>
      <Card>
        <div className="stack">
          <p>
            Sending this to your customer comes next. Soon you will be able to send it from here.
          </p>
          <ButtonLink variant="secondary" href={`/app/quotes/${id}`}>
            Back to the quote
          </ButtonLink>
        </div>
      </Card>
    </>
  );
}
