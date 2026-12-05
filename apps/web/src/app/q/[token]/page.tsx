import { formatCents } from "@benchbook/engine";
import { notFound } from "next/navigation";
import { ChangeSummary, Notice, QuotePaper } from "@/ui";
import { formatDay, formatWithZone } from "@/lib/format-time";
import { RECORDED_NOTE } from "@/lib/sending";
import { standingOf } from "@/lib/quote-standing";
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
 *
 * A change to a job the customer already approved shows the whole new quote,
 * then what changed: the maker's reason, the price before, the new price and
 * the difference. The job's deposit stays as it was, so none is shown or asked
 * for again.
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
  const change = quote.change;
  const what = change ? "change" : "quote";
  const standing = standingOf({ ...quote, what });

  return (
    <div className="stack">
      {change ? (
        <p>
          {quote.shopName} changed the quote for your job. Here is the whole new quote, then what
          changed. Nothing changes until you approve it.
        </p>
      ) : null}
      <QuotePaper
        headingLevel={1}
        shopName={quote.shopName}
        title={quote.title}
        lines={quote.lines}
        totalCents={quote.totalCents}
        depositCents={change ? 0 : quote.depositCents}
      />

      {change ? (
        <ChangeSummary
          reason={change.reason}
          earlierTotalCents={change.earlierTotalCents}
          newTotalCents={quote.totalCents}
        />
      ) : null}

      {standing.kind === "approved" ? (
        <section className="bb-card" aria-labelledby="approved-heading">
          <h2 id="approved-heading">Approved</h2>
          <p role="status">
            You approved this {what} on {formatWithZone(quote.approvedAt!, zone)}.
          </p>
        </section>
      ) : standing.kind === "form" ? (
        <section className="bb-card" aria-labelledby="approve-heading">
          <h2 id="approve-heading">Approve this {what}</h2>
          {standing.note ? <Notice>{standing.note}</Notice> : null}
          <ApproveForm
            token={token}
            fingerprint={quote.fingerprint}
            wording={quote.approvalWording}
            recordedNote={RECORDED_NOTE}
            timeZone={zone}
            what={what}
          />
          <p className="bb-help">This link works until {formatDay(quote.linkExpiresAt, zone)}.</p>
        </section>
      ) : (
        <section className="bb-card" aria-labelledby="standing-heading">
          <h2 id="standing-heading">Where this stands</h2>
          <Notice>{standing.note}</Notice>
        </section>
      )}

      {!change && quote.paymentLink && quote.depositCents > 0 ? (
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
