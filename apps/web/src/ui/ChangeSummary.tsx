import { changeInCents, formatCents } from "@benchbook/engine";
import { Card, Rows } from "./display";

export type ChangeSummaryProps = {
  /** Why the job changed, in the maker's words. */
  reason: string;
  /** The total before the change. */
  earlierTotalCents: number;
  /** The total with the change. */
  newTotalCents: number;
  /** The card's title. Default "What changed". */
  title?: string;
  /** Heading level for the title. Default 2. */
  headingLevel?: 2 | 3;
};

/** "$220.00 more", "$50.00 less" or "The same price", worked by the engine. */
export function priceDifferenceText(earlierTotalCents: number, newTotalCents: number): string {
  const diff = changeInCents(earlierTotalCents, newTotalCents);
  if (diff === 0) return "The same price";
  return diff > 0 ? `${formatCents(diff)} more` : `${formatCents(-diff)} less`;
}

/**
 * A change to a job in plain words: the reason, the total before, the new
 * total and the difference. The customer's page, the preview and the job
 * screen show the same card, so the maker sees what the customer sees.
 */
export function ChangeSummary({
  reason,
  earlierTotalCents,
  newTotalCents,
  title = "What changed",
  headingLevel = 2,
}: ChangeSummaryProps) {
  return (
    <Card title={title} headingLevel={headingLevel}>
      <div className="stack">
        <p className="bb-break">{reason}</p>
        <Rows
          rows={[
            { label: "Price before", value: formatCents(earlierTotalCents) },
            { label: "New price", value: formatCents(newTotalCents) },
            { label: "Difference", value: priceDifferenceText(earlierTotalCents, newTotalCents) },
          ]}
        />
      </div>
    </Card>
  );
}
