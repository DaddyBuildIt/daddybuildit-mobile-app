import Link from "next/link";
import {
  FOLLOW_UP_AFTER_DAYS,
  formatCents,
  type QuoteOutcomesResult,
  type WorkBookedResult,
} from "@benchbook/engine";
import {
  countText,
  daysText,
  hoursText,
  PERIOD_PHRASES,
  waitedText,
  type FollowUpsView,
  type Period,
  type ShopRateCheckView,
} from "@/lib/numbers";
import { followUpOpenedNote } from "@/lib/facts";
import { ButtonLink, Card, LinkList } from "@/ui";
import { Figure, Figures } from "./Parts";
import s from "./numbers.module.css";

/** A change's difference to the job's price: "Adds $150.00", "Takes off $20.00" or "No change". */
function changeDifferenceText(cents: number): string {
  if (cents > 0) return `Adds ${formatCents(cents)}`;
  if (cents < 0) return `Takes off ${formatCents(-cents)}`;
  return "No change";
}

/** How quotes end: won, lost, waiting, the win rate, days to a yes and the value waiting. */
export function QuotesSection({
  data,
  period,
  followUps,
}: {
  data: QuoteOutcomesResult;
  period: Period;
  followUps: FollowUpsView;
}) {
  const any = data.won + data.lost + data.waiting + data.cancelled > 0;
  if (!any) {
    return (
      <Card title="How quotes end">
        <div className="stack">
          <p className={s.sentence}>
            Send your first quote and this fills in. It shows how many quotes your customers say yes
            to, how long they take and how much is waiting on an answer.
          </p>
          <ButtonLink variant="secondary" block href="/app/quotes">
            Go to your quotes
          </ButtonLink>
        </div>
      </Card>
    );
  }
  const decided = data.won + data.lost;
  return (
    <Card title="How quotes end">
      <div className="stack">
        <p className={s.sentence}>
          {data.winRatePercent === null
            ? `No quote has been decided yet ${PERIOD_PHRASES[period]}.`
            : `Your customers said yes to ${data.won} of ${decided} decided quotes ${PERIOD_PHRASES[period]}.`}
          {data.waiting > 0
            ? ` ${formatCents(data.waitingValueCents)} is waiting on an answer. A friendly nudge can help.`
            : ""}
        </p>
        <Figures label="How your quotes ended">
          <Figure label="Won" value={String(data.won)} note="Customer said yes" />
          <Figure label="Lost" value={String(data.lost)} note="Declined or ran out of time" />
          <Figure label="Waiting" value={String(data.waiting)} note="Sent, no answer yet" />
          <Figure
            label="Win rate"
            value={data.winRatePercent === null ? "-" : `${data.winRatePercent}%`}
            note={
              data.winRatePercent === null
                ? "Needs one quote won or lost"
                : "Won out of won plus lost"
            }
          />
          <Figure
            label="Days to a yes"
            value={data.medianDaysToYes === null ? "-" : daysText(data.medianDaysToYes)}
            note={
              data.medianDaysToYes === null
                ? "Needs one quote won"
                : "The middle time from sent to yes"
            }
          />
          <Figure
            label="Value waiting"
            value={formatCents(data.waitingValueCents)}
            note={`Across ${countText(data.waiting, "quote", "quotes")}`}
          />
        </Figures>
        {data.cancelled > 0 ? (
          <p className={s.quiet}>
            {countText(data.cancelled, "quote was", "quotes were")} cancelled. Those are not counted
            in the win rate.
          </p>
        ) : null}
        {data.byKind.filter((k) => k.kindId !== null).length > 0 ? (
          <div>
            <h3 className={s.sub}>By kind of work</h3>
            <ul className={s.bars} aria-label="How quotes ended by kind of work">
              {data.byKind.map((k) => (
                <li className={s.bar} key={k.kindId ?? "none"}>
                  <span className={s.barHead}>
                    <span className={s.barName}>{k.kindName ?? "No kind of work"}</span>
                    <span className={s.barFigure}>
                      {k.winRatePercent === null ? "No rate yet" : `${k.winRatePercent}% won`}
                    </span>
                  </span>
                  <span className={s.note}>
                    Won {k.won}, lost {k.lost}, waiting {k.waiting}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div id="follow-up" className="stack">
          <h3 className={s.sub}>Quotes to follow up</h3>
          {followUps.count === 0 ? (
            <p className={s.sentence}>
              No quote has gone more than {FOLLOW_UP_AFTER_DAYS} days without an answer. Quotes that
              do will be listed here.
            </p>
          ) : (
            <>
              <p className={s.sentence}>
                {countText(followUps.count, "quote has", "quotes have")} gone more than{" "}
                {FOLLOW_UP_AFTER_DAYS} days without an answer, {formatCents(followUps.valueCents)}{" "}
                in all. The one waiting longest is first. A friendly nudge can help.
              </p>
              <LinkList
                label="Quotes to follow up"
                items={followUps.quotes.map((q) => ({
                  id: q.id,
                  href: `/app/quotes/${q.id}`,
                  label: q.title,
                  detail: `${q.customerName ?? "No customer"}. ${waitedText(q.daysWaiting)}. ${followUpOpenedNote(q)}.`,
                  aside: <span>{formatCents(q.priceCents)}</span>,
                }))}
              />
            </>
          )}
          {followUps.changes.length > 0 ? (
            <>
              <p className={s.sentence}>
                {countText(followUps.changes.length, "change has", "changes have")} gone more than{" "}
                {FOLLOW_UP_AFTER_DAYS} days without an answer. The job is already yours at its
                price, so this money is not counted as waiting. The one waiting longest is first.
              </p>
              <LinkList
                label="Changes to jobs to follow up"
                items={followUps.changes.map((c) => ({
                  id: c.id,
                  href: `/app/jobs/${c.jobId}`,
                  label: c.title,
                  detail: `Change to a job. ${c.customerName ?? "No customer"}. ${waitedText(c.daysWaiting)}.`,
                  aside: <span>{changeDifferenceText(c.differenceCents)}</span>,
                }))}
              />
            </>
          ) : null}
        </div>
        <p className={s.sentence}>
          <Link href="/app/quotes">Open your quotes</Link>
        </p>
      </div>
    </Card>
  );
}

/** Work booked: hours still to do, weeks at the recent pace, money still to come. */
export function BookedSection({ data, weeks }: { data: WorkBookedResult; weeks: number }) {
  const nothing =
    data.bookedMinutes === 0 && data.moneyToComeCents === 0 && data.finishedJobs === 0;
  if (nothing) {
    return (
      <Card title="Work booked">
        <div className="stack">
          <p className={s.sentence}>
            Nothing is booked right now. When a customer approves a quote, the work and the money to
            come show up here.
          </p>
          <ButtonLink variant="secondary" block href="/app/quotes">
            Go to your quotes
          </ButtonLink>
        </div>
      </Card>
    );
  }
  return (
    <Card title="Work booked">
      <div className="stack">
        <p className={s.sentence}>
          {data.weeksBooked === null
            ? "You have work booked, but no time was logged in the last 4 weeks, so there is no pace to measure it against. Log your time as you go."
            : `At the pace you logged over the last ${weeks} weeks (${hoursText(data.paceHoursPerWeek)} a week), you are booked for about ${data.weeksBooked} ${data.weeksBooked === 1 ? "week" : "weeks"}.`}
        </p>
        <Figures label="Work booked">
          <Figure
            label="Hours booked"
            value={hoursText(data.bookedHours)}
            note="Left on open jobs and approved quotes"
          />
          <Figure
            label="Weeks of work"
            value={data.weeksBooked === null ? "-" : String(data.weeksBooked)}
            note="At your recent pace"
          />
          <Figure
            label="Money to come"
            value={formatCents(data.moneyToComeCents)}
            note="Price less deposits you marked received"
          />
          {data.finishedJobs > 0 ? (
            <Figure
              label="Finished, waiting to be closed out"
              value={formatCents(data.finishedMoneyToComeCents)}
              note={`Still to come on ${countText(data.finishedJobs, "finished job", "finished jobs")}`}
            />
          ) : null}
        </Figures>
        <p className={s.quiet}>
          Money to come is the price of your open jobs before materials and extras.
          {data.finishedJobs > 0
            ? " Jobs you have marked done but not closed out are counted on their own line, so they do not hide."
            : ""}
        </p>
        <p className={s.sentence}>
          <Link href="/app/jobs">Open your jobs</Link>
        </p>
      </div>
    </Card>
  );
}

/** Shop rate check: what the rate assumes against the hours really logged. */
export function RateCheckSection({ data }: { data: ShopRateCheckView }) {
  const note = (
    <p className={s.quiet}>
      Only time you log on jobs in the app counts here. Paid hours are the hours you can charge a
      customer for. Nothing on this page changes your shop rate.
    </p>
  );
  const link = (
    <ButtonLink variant="secondary" block href="/app/more/shop-rate">
      Open your shop rate
    </ButtonLink>
  );
  if (data.state === "no_rate") {
    return (
      <Card title="Shop rate check">
        <div className="stack">
          <p className={s.sentence}>
            Set your shop rate first. Then this shows whether it fits the hours you really work.
          </p>
          {link}
        </div>
      </Card>
    );
  }
  if (data.state === "not_enough") {
    return (
      <Card title="Shop rate check">
        <div className="stack">
          <p className={s.sentence}>
            Not enough yet. This needs time logged in at least {data.weeksNeeded} of the last 8
            weeks, and you have {data.weeksWithTime}. Keep logging your time on jobs.
          </p>
          <Figures label="What your shop rate assumes">
            <Figure
              label="Your rate assumes"
              value={hoursText(data.assumedPaidHoursPerWeek)}
              note="Paid hours a week"
            />
          </Figures>
          {note}
          {link}
        </div>
      </Card>
    );
  }
  const higher = data.differenceCents > 0;
  return (
    <Card title="Shop rate check">
      <div className="stack">
        <p className={s.sentence}>
          {higher
            ? `You log fewer paid hours than your rate assumes. At the hours you really log, an hour would have to cost ${formatCents(data.rateAtLoggedHoursCents)} to cover your overhead and pay. Your rate now is ${formatCents(data.currentRateCents)}.`
            : `You log as many paid hours as your rate assumes, or more, so your rate of ${formatCents(data.currentRateCents)} an hour is enough to cover your overhead and pay.`}
        </p>
        <Figures label="Your shop rate against your logged hours">
          <Figure
            label="Your rate assumes"
            value={hoursText(data.assumedPaidHoursPerWeek)}
            note="Paid hours a week"
          />
          <Figure
            label="You logged"
            value={hoursText(data.loggedPaidHoursPerWeek)}
            note="A week, over the last 8 weeks"
          />
          <Figure
            label="Rate at those hours"
            value={formatCents(data.rateAtLoggedHoursCents)}
            note="An hour"
          />
        </Figures>
        {note}
        {link}
      </div>
    </Card>
  );
}
