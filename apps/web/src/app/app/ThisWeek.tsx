import { FOLLOW_UP_AFTER_DAYS, formatCents, type ThisWeekResult } from "@benchbook/engine";
import { countText, hoursText } from "@/lib/numbers";
import { ButtonLink, Card, LinkList, StatusChip, type LinkListItem } from "@/ui";

/** What a change would do to the job's price, in words. It is not money waiting. */
function changeMoneyText(differenceCents: number, count: number): string {
  const who = count === 1 ? "It" : "Together they";
  if (differenceCents > 0)
    return `${who} would add ${formatCents(differenceCents)} to the job price.`;
  if (differenceCents < 0) {
    return `${who} would take ${formatCents(-differenceCents)} off the job price.`;
  }
  return `${who} would not change the job price.`;
}

/**
 * This week, on Today: a short strip of figures, each a link to where the maker
 * acts on it. Every figure comes from the engine (`computeThisWeek`); the words
 * here only name it. A shop with nothing yet sees one calm line.
 */
export function ThisWeek({ week }: { week: ThisWeekResult }) {
  const nothingYet =
    week.minutesLogged === 0 &&
    week.waiting.count === 0 &&
    week.finished.count === 0 &&
    week.hourPaid === null;

  const items: LinkListItem[] = [
    {
      id: "hours",
      href: "/app/jobs",
      label: `${hoursText(week.hoursLogged)} logged`,
      detail: "Time you logged on jobs in the last 7 days.",
    },
    {
      id: "waiting",
      href: "/app/quotes",
      label:
        week.waiting.count === 0
          ? "No quotes waiting for an answer"
          : `${countText(week.waiting.count, "quote", "quotes")} waiting for an answer`,
      detail:
        week.waiting.count === 0
          ? "Quotes you send show up here until your customer answers."
          : "Sent to a customer who has not said yes or no yet.",
      aside:
        week.waiting.count === 0 ? undefined : <span>{formatCents(week.waiting.valueCents)}</span>,
    },
  ];
  if (week.followUps.count > 0) {
    items.push({
      id: "follow-up",
      href: "/app/more/numbers#follow-up",
      label: `${countText(week.followUps.count, "quote", "quotes")} to follow up`,
      detail: `Sent more than ${FOLLOW_UP_AFTER_DAYS} days ago with no answer. A friendly nudge can help.`,
      aside: <span>{formatCents(week.followUps.valueCents)}</span>,
    });
  }
  if (week.changeFollowUps.count > 0 && week.changeFollowUps.firstJobId) {
    const c = week.changeFollowUps;
    items.push({
      id: "change-follow-up",
      href: `/app/jobs/${c.firstJobId}`,
      label: `${countText(c.count, "change", "changes")} to a job to follow up`,
      detail: `Sent more than ${FOLLOW_UP_AFTER_DAYS} days ago with no answer. ${changeMoneyText(c.differenceCents, c.count)} This opens the one waiting longest.`,
    });
  }
  if (week.nearQuoted.count > 0 && week.nearQuoted.firstJobId) {
    const n = week.nearQuoted;
    items.push({
      id: "near-quoted",
      href: `/app/jobs/${n.firstJobId}`,
      label: `${countText(n.count, "job", "jobs")} close to ${n.count === 1 ? "its" : "their"} quoted time`,
      detail: "A stage has used most of the time quoted for it. This opens the first one.",
    });
  }
  if (week.finished.count > 0 && week.finished.firstJobId) {
    items.push({
      id: "finished",
      href: `/app/jobs/${week.finished.firstJobId}`,
      label: `${countText(week.finished.count, "job", "jobs")} finished, waiting to be closed out`,
      detail: "Close one out to see what it really paid. This opens the one waiting longest.",
    });
  }
  if (week.hourPaid) {
    const h = week.hourPaid;
    items.push({
      id: "hour-paid",
      href: "/app/more/numbers",
      label:
        h.hourPaidCents === null
          ? "No hour figure yet"
          : `An hour paid ${formatCents(h.hourPaidCents)}`,
      detail:
        h.hourPaidCents === null
          ? "No time was logged on the jobs you closed in the last 90 days."
          : `Over ${countText(h.jobs, "job", "jobs")} closed in the last 90 days.${
              h.shopRateCents === null ? "" : ` Your shop rate is ${formatCents(h.shopRateCents)}.`
            }`,
      aside:
        h.versusShopRate === null ? undefined : (
          <StatusChip tone={h.versusShopRate === "below" ? "warn" : "good"}>
            {h.versusShopRate === "above"
              ? "Above your rate"
              : h.versusShopRate === "below"
                ? "Below your rate"
                : "Right on your rate"}
          </StatusChip>
        ),
    });
  }

  return (
    <Card title="This week">
      <div className="stack">
        {nothingYet ? (
          <p>
            This fills in as you go: the hours you log, quotes waiting on an answer, jobs to close
            out and what an hour really paid.
          </p>
        ) : (
          <LinkList label="This week" items={items} />
        )}
        <ButtonLink variant="secondary" block href="/app/more/numbers">
          See your numbers
        </ButtonLink>
      </div>
    </Card>
  );
}
