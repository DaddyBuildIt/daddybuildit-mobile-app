import { formatCents } from "@benchbook/engine";
import { notFound } from "next/navigation";
import { QuotePaper } from "@/ui";
import { formatDay, formatWithZone } from "@/lib/format-time";
import { RECORDED_NOTE } from "@/lib/sending";
import { readPublicQuote } from "@/server/public-quote";
import { ApproveForm } from "./ApproveForm";

export const dynamic = "force-dynamic";

/**
 * Times on this page. The customer's copy does not carry the shop's time
 * zone, so times are shown in US Eastern Time with the zone named.
 */
const ZONE = "America/New_York";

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
          <p role="status">You approved this quote on {formatWithZone(quote.approvedAt, ZONE)}.</p>
        </section>
      ) : (
        <section className="bb-card" aria-labelledby="approve-heading">
          <h2 id="approve-heading">Approve this quote</h2>
          <ApproveForm
            token={token}
            fingerprint={quote.fingerprint}
            wording={quote.approvalWording}
            recordedNote={RECORDED_NOTE}
          />
          <p className="bb-help">This link works until {formatDay(quote.linkExpiresAt, ZONE)}.</p>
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
