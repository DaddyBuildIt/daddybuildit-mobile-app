import { formatCents } from "@benchbook/engine";
import Link from "next/link";
import { StatusChip } from "@/ui";
import type { ReadyQuote } from "@/lib/jobs";
import { StartJobButton } from "./StartJobButton";

/** Approved quotes with no job yet, each with its "Start the job" button. */
export function ReadyToStart({ quotes, label }: { quotes: ReadyQuote[]; label: string }) {
  return (
    <ul className="bb-items" aria-label={label}>
      {quotes.map((q) => (
        <li key={q.id}>
          <div className="bb-item__head">
            <Link className="bb-break" href={`/app/quotes/${q.id}`} id={`ready-${q.id}`}>
              <strong>{q.title}</strong>
            </Link>
            <span className="bb-item__amount">{formatCents(q.priceCents)}</span>
          </div>
          <span className="bb-item__detail">
            {q.customerName ?? "No customer"}
            {q.depositCents > 0 ? `, ${formatCents(q.depositCents)} deposit` : ""}
          </span>
          <div>
            <StatusChip tone="good">Approved</StatusChip>
          </div>
          <StartJobButton quoteId={q.id} describedBy={`ready-${q.id}`} />
        </li>
      ))}
    </ul>
  );
}
