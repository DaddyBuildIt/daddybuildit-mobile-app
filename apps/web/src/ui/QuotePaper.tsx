import { formatCents } from "@benchbook/engine";
import type { ReactNode } from "react";

export type PaperLine = {
  description: string;
  quantity?: number | string | null;
  unit?: string | null;
};

export type QuotePaperProps = {
  shopName: string;
  title: string;
  lines: readonly PaperLine[];
  totalCents: number;
  depositCents: number;
  /** The heading level of the title. Default 2. */
  headingLevel?: 1 | 2;
  /** Anything to add at the foot of the paper (a payment link, say). */
  children?: ReactNode;
};

/**
 * The customer's quote as a sheet of paper: the shop, the title, the maker's
 * "what you get" lines, one price and the deposit. It shows only what it is
 * given, so the preview and the customer's page look the same.
 */
export function QuotePaper({
  shopName,
  title,
  lines,
  totalCents,
  depositCents,
  headingLevel = 2,
  children,
}: QuotePaperProps) {
  const Title = headingLevel === 1 ? "h1" : "h2";
  return (
    <article className="bb-paper" aria-label="The customer's quote">
      <p className="bb-paper__shop">{shopName}</p>
      <Title className="bb-break">{title}</Title>
      <ul className="bb-paper__lines">
        {lines.map((line, i) => {
          const amount = [line.quantity, line.unit]
            .filter((v) => v !== null && v !== undefined && v !== "")
            .join(" ");
          return (
            <li key={i} className="bb-break">
              {amount ? <span className="bb-paper__qty">{amount}</span> : null}
              <span>{line.description}</span>
            </li>
          );
        })}
      </ul>
      <dl className="bb-paper__totals">
        <div>
          <dt>Price</dt>
          <dd>{formatCents(totalCents)}</dd>
        </div>
        {depositCents > 0 ? (
          <div>
            <dt>Deposit to start</dt>
            <dd>{formatCents(depositCents)}</dd>
          </div>
        ) : null}
      </dl>
      {children}
    </article>
  );
}
