import { formatCents } from "@benchbook/engine";
import { notFound } from "next/navigation";
import { QuotePaper } from "@/ui";
import { formatDay, formatWithZone } from "@/lib/format-time";
import { RECORDED_NOTE } from "@/lib/sending";
import { readPublicQuote } from "@/server/public-quote";
import { ApproveForm } from "./ApproveForm";

export const dynamic = "force-dynamic";

function hostOf(link: string): string {
  try {
    return new URL(link).hostname;
  } catch {
    return "the shop's payment page";
  }
}

/**
 * The customer's quote: rendered on the server from the cleaned copy only,
 * through the public database role. It never looks at who is signed in, so
 * it is the same for the maker, the customer and anyone they forward it to.
 * Every link that does not work gets the one not-found page (status 404).
 */
export default async function CustomerQuotePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const quote = await readPublicQuote(token);
  if (!quote) notFound();
  // Times are shown in the shop's own time zone, with the zone named, so the
  // shop and the customer read the same clock wherever the customer is.
  const zone = quote.shopTimeZone;

  return (
    <div className="stack">
      <QuotePaper
        headingLevel={1}
        shopName={quote.shopName}
        title={quote.title}
        lines={quote.lines}
        totalCents={quote.totalCents}
        depositCents={quote.depositCents}
      />

      {quote.approvedAt ? (
        <section className="bb-card" aria-labelledby="approved-heading">
          <h2 id="approved-heading">Approved</h2>
          <p role="status">You approved this quote on {formatWithZone(quote.approvedAt, zone)}.</p>
        </section>
      ) : (
        <section className="bb-card" aria-labelledby="approve-heading">
          <h2 id="approve-heading">Approve this quote</h2>
          <ApproveForm
            token={token}
            fingerprint={quote.fingerprint}
            wording={quote.approvalWording}
            recordedNote={RECORDED_NOTE}
            timeZone={zone}
          />
          <p className="bb-help">This link works until {formatDay(quote.linkExpiresAt, zone)}.</p>
        </section>
      )}

      {quote.paymentLink && quote.depositCents > 0 ? (
        <section className="bb-card" aria-labelledby="pay-heading">
          <h2 id="pay-heading">Paying the deposit</h2>
          <p>
            {quote.shopName} asks for {formatCents(quote.depositCents)} to start. Their payment page
            is at {hostOf(quote.paymentLink)}. Benchbook never handles your money.
          </p>
          <a
            className="bb-btn bb-btn--secondary bb-btn--block"
            href={quote.paymentLink}
            rel="noopener noreferrer nofollow"
          >
            Go to the payment page
          </a>
        </section>
      ) : null}
    </div>
  );
}
