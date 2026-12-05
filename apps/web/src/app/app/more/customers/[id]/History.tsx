import {
  formatCents,
  type CustomerHistoryResult,
  type CustomerQuoteOutcome,
} from "@benchbook/engine";
import { Figure, Figures } from "@/app/app/more/numbers/Parts";
import numbers from "@/app/app/more/numbers/numbers.module.css";
import { formatDay } from "@/lib/format-time";
import { countText, hoursText } from "@/lib/numbers";
import { Card, LinkList, StatusChip, type ChipTone } from "@/ui";

const OUTCOME: Record<CustomerQuoteOutcome, { text: string; tone: ChipTone }> = {
  won: { text: "Said yes", tone: "good" },
  lost: { text: "Said no or ran out of time", tone: "neutral" },
  waiting: { text: "Waiting for an answer", tone: "info" },
  cancelled: { text: "Cancelled", tone: "neutral" },
};

/** One customer's history: their quotes by how they ended, closed jobs, what was billed and what an hour paid. */
export function History({
  name,
  data,
  timeZone,
}: {
  name: string;
  data: CustomerHistoryResult;
  timeZone: string;
}) {
  const day = (ms: number) => formatDay(new Date(ms).toISOString(), timeZone);
  if (data.quotes.length === 0 && data.jobs.length === 0) {
    return (
      <Card title="History">
        <p className={numbers.sentence}>
          Nothing yet. When you send {name} a quote, how it ends and what their jobs pay show up
          here.
        </p>
      </Card>
    );
  }
  return (
    <Card title="History">
      <div className="stack">
        <p className={numbers.sentence}>
          {data.jobs.length === 0
            ? `You have sent ${name} ${countText(data.quotes.length, "quote", "quotes")}. No job for ${name} has been closed out yet, so there is no hour figure.`
            : data.hourPaidCents === null
              ? `You closed out ${countText(data.jobs.length, "job", "jobs")} for ${name} and billed ${formatCents(data.totalBilledCents)}. No time was logged on them, so there is no hour figure.`
              : `You closed out ${countText(data.jobs.length, "job", "jobs")} for ${name}, billed ${formatCents(data.totalBilledCents)}, and an hour paid ${formatCents(data.hourPaidCents)} over ${hoursText(data.totalHours)}.${
                  data.versusShopRate === "above"
                    ? " That is above your shop rate."
                    : data.versusShopRate === "below"
                      ? " That is below your shop rate."
                      : ""
                }`}
        </p>
        <Figures label="Their history in numbers">
          <Figure
            label="Billed"
            value={formatCents(data.totalBilledCents)}
            note="The price of their closed jobs"
          />
          <Figure
            label="An hour paid"
            value={data.hourPaidCents === null ? "-" : formatCents(data.hourPaidCents)}
            note={
              data.hourPaidCents === null
                ? "Needs a closed job with time logged"
                : "Across their closed jobs, worked from sums"
            }
          />
          <Figure label="Quotes said yes to" value={String(data.won)} note="Sent and approved" />
          <Figure label="Said no" value={String(data.lost)} note="Declined or ran out of time" />
          <Figure label="Waiting" value={String(data.waiting)} note="Sent, no answer yet" />
          {data.cancelled > 0 ? (
            <Figure label="Cancelled" value={String(data.cancelled)} note="Not counted as a no" />
          ) : null}
        </Figures>

        {data.quotes.length > 0 ? (
          <div className="stack">
            <h3 className={numbers.sub}>Their quotes</h3>
            <LinkList
              label="Their quotes"
              items={data.quotes.map((q) => ({
                id: q.id,
                href: `/app/quotes/${q.id}`,
                label: q.title,
                detail: `Sent ${day(q.sentAtMs)}`,
                aside: (
                  <>
                    <StatusChip tone={OUTCOME[q.outcome].tone}>
                      {OUTCOME[q.outcome].text}
                    </StatusChip>
                    <span>{formatCents(q.priceCents)}</span>
                  </>
                ),
              }))}
            />
          </div>
        ) : null}

        {data.jobs.length > 0 ? (
          <div className="stack">
            <h3 className={numbers.sub}>Their closed jobs</h3>
            <LinkList
              label="Their closed jobs"
              items={data.jobs.map((j) => ({
                id: j.id,
                href: `/app/jobs/${j.id}`,
                label: j.title,
                detail: `Closed ${day(j.closedAtMs)}. ${
                  j.hourPaidCents === null
                    ? "No time logged."
                    : `An hour paid ${formatCents(j.hourPaidCents)}.`
                }`,
                aside: <span>{formatCents(j.billedCents)} billed</span>,
              }))}
            />
          </div>
        ) : null}
      </div>
    </Card>
  );
}
