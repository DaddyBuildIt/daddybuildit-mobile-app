import Link from "next/link";
import { formatCents, scaleBars, type ClosedJobsResult } from "@benchbook/engine";
import { moneyGapText } from "@/lib/closeout";
import {
  countText,
  hoursText,
  monthLabel,
  percentGapText,
  PERIOD_PHRASES,
  type Period,
} from "@/lib/numbers";
import { formatMinutes } from "@/lib/quotes";
import { BigNumber, ButtonLink, Card, Rows, StatusChip } from "@/ui";
import { Bar } from "./Parts";
import s from "./numbers.module.css";

const perHour = (cents: number) => `${formatCents(cents)} an hour`;

/** What an hour really paid: the headline, the month trend and the kinds of work. */
export function HourPaidSection({
  data,
  shopRateCents,
  period,
}: {
  data: ClosedJobsResult;
  shopRateCents: number | null;
  period: Period;
}) {
  if (data.jobs === 0) {
    return (
      <Card title="What an hour really paid">
        <div className="stack">
          <p className={s.sentence}>
            Close out your first job and this fills in. It shows what each hour of your time paid
            after materials and extras, and which kinds of work pay best.
          </p>
          <ButtonLink variant="secondary" block href="/app/jobs">
            Go to your jobs
          </ButtonLink>
        </div>
      </Card>
    );
  }
  const hour = data.hourPaidCents;
  const vsRate =
    hour === null || shopRateCents === null
      ? null
      : hour > shopRateCents
        ? "above"
        : hour < shopRateCents
          ? "below"
          : "at";
  const months = data.byMonth.slice(-12);
  const monthWidths = scaleBars(months.map((m) => m.hourPaidCents ?? 0));
  const kindWidths = scaleBars(data.byKind.map((k) => k.hourPaidCents ?? 0));
  const jobs = countText(data.jobs, "closed job", "closed jobs");
  const below = data.byKind.filter((k) => k.versusShopRate === "below");

  return (
    <Card title="What an hour really paid">
      <div className="stack">
        <div className={s.hero}>
          <BigNumber
            label="Each hour paid"
            value={hour === null ? "-" : formatCents(hour)}
            note="after materials and extras"
            tone={vsRate === "below" ? "warn" : vsRate === null ? "neutral" : "good"}
          />
          <div className={s.beside}>
            <span className={s.label}>Your shop rate</span>
            <span className={s.value}>
              {shopRateCents === null ? "Not set" : formatCents(shopRateCents)}
            </span>
            {shopRateCents === null ? null : <span className={s.note}>an hour</span>}
          </div>
        </div>
        <p className={s.sentence}>
          {hour === null
            ? `You have ${jobs} ${PERIOD_PHRASES[period]}, but none has time logged on it, so there is no hourly number yet. Log your time on the next job.`
            : `Over ${jobs} ${PERIOD_PHRASES[period]} you worked ${hoursText(data.totalHours)}. ${
                vsRate === "above"
                  ? "That pays more than your shop rate."
                  : vsRate === "below"
                    ? "That pays less than your shop rate. See which kinds of work pull it down below."
                    : vsRate === "at"
                      ? "That is right at your shop rate."
                      : "Set your shop rate to see how this compares."
              }`}
        </p>
        {data.jobsWithTime < data.jobs ? (
          <p className={s.quiet}>
            {countText(data.jobs - data.jobsWithTime, "job has", "jobs have")} no time logged, so{" "}
            {data.jobs - data.jobsWithTime === 1 ? "it is" : "they are"} left out of the hours.
          </p>
        ) : null}

        {months.length > 0 ? (
          <div>
            <h3 className={s.sub}>Month by month</h3>
            <ul className={s.bars} aria-label="What an hour paid each month">
              {months.map((m, i) => (
                <li className={s.bar} key={m.month}>
                  <span className={s.barHead}>
                    <span className={s.barName}>{monthLabel(m.month)}</span>
                    <span className={s.barFigure}>
                      {m.hourPaidCents === null
                        ? "No time logged"
                        : `${perHour(m.hourPaidCents)}${m.hourPaidCents < 0 ? ", lost money" : ""}`}
                      {` (${countText(m.jobs, "job", "jobs")})`}
                    </span>
                  </span>
                  <Bar
                    percent={monthWidths[i]!}
                    kind={m.hourPaidCents !== null && m.hourPaidCents < 0 ? "loss" : "good"}
                  />
                </li>
              ))}
            </ul>
            <p className={s.quiet}>
              Each month is the jobs you closed out in it. One job can swing a month.
            </p>
          </div>
        ) : null}

        <div>
          <h3 className={s.sub}>Kinds of work, best first</h3>
          <ul className={s.bars} aria-label="What an hour paid by kind of work">
            {data.byKind.map((k, i) => (
              <li className={s.bar} key={k.kindId ?? "none"}>
                <span className={s.barHead}>
                  <span className={s.barName}>{k.kindName ?? "No kind of work"}</span>
                  <span className={s.barFigure}>
                    {k.hourPaidCents === null ? "No time logged" : perHour(k.hourPaidCents)}
                    {` (${countText(k.jobs, "job", "jobs")})`}
                  </span>
                </span>
                <Bar
                  percent={kindWidths[i]!}
                  kind={k.hourPaidCents !== null && k.hourPaidCents < 0 ? "loss" : "good"}
                />
                {k.versusShopRate === "below" ? (
                  <span className={s.chips}>
                    <StatusChip tone="warn">Pays less than your shop rate</StatusChip>
                  </span>
                ) : k.versusShopRate === "above" ? (
                  <span className={s.chips}>
                    <StatusChip tone="good">Pays more than your shop rate</StatusChip>
                  </span>
                ) : k.versusShopRate === "same" ? (
                  <span className={s.chips}>
                    <StatusChip>Right at your shop rate</StatusChip>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          <p className={s.quiet}>
            {below.length > 0
              ? `${below.map((k) => k.kindName ?? "Jobs with no kind").join(", ")} ${below.length === 1 ? "pays" : "pay"} less than an hour of your shop costs. Look at ${below.length === 1 ? "its" : "their"} prices before you quote again.`
              : shopRateCents === null
                ? "Set your shop rate and each kind of work is marked against it."
                : "Every kind of work with time logged pays at least your shop rate."}
          </p>
        </div>
      </div>
    </Card>
  );
}

/** Where the hours go: each stage, quoted against what it took. */
export function StagesSection({ data }: { data: ClosedJobsResult }) {
  if (data.byStage.length === 0) {
    return (
      <Card title="Where the hours go">
        <div className="stack">
          <p className={s.sentence}>
            Log your time on a job and close it out, and this fills in. It shows each stage of your
            work, what you quoted for it and what it really took.
          </p>
          <ButtonLink variant="secondary" block href="/app/jobs">
            Go to your jobs
          </ButtonLink>
        </div>
      </Card>
    );
  }
  const widths = scaleBars(data.byStage.flatMap((x) => [x.quotedMinutes, x.actualMinutes]));
  const worst = data.worstStage;
  return (
    <Card title="Where the hours go">
      <div className="stack">
        <p className={s.sentence}>
          {data.hoursVsQuotedPercent === null
            ? `You logged ${hoursText(data.totalHours)} on these jobs.`
            : `You logged ${hoursText(data.totalHours)} on these jobs, ${percentGapText(data.hoursVsQuotedPercent)} compared with what you quoted.`}{" "}
          {worst
            ? `${worst.stage} ran over the most: ${formatMinutes(worst.differenceMinutes)} more than quoted, across ${countText(worst.jobs, "job", "jobs")}.`
            : "No stage ran over its quote."}
        </p>
        {worst ? (
          <p className={s.sentence}>
            Quote more time for it next time.{" "}
            <Link href="/app/more/lessons">See what your jobs taught you</Link>
          </p>
        ) : null}
        <ul className={s.bars} aria-label="Quoted time and real time by stage">
          {data.byStage.map((st, i) => (
            <li className={s.bar} key={st.stage}>
              <span className={s.barHead}>
                <span className={s.barName}>{st.stage}</span>
                <span className={s.barFigure}>
                  {st.percentOver === null
                    ? "Not quoted"
                    : st.differenceMinutes === 0
                      ? "On the quote"
                      : percentGapText(st.percentOver)}
                </span>
              </span>
              <span className={s.barLine}>
                <span className={s.barLabel}>Quoted {formatMinutes(st.quotedMinutes)}</span>
                <Bar percent={widths[i * 2]!} kind="quoted" />
              </span>
              <span className={s.barLine}>
                <span className={s.barLabel}>Took {formatMinutes(st.actualMinutes)}</span>
                <Bar
                  percent={widths[i * 2 + 1]!}
                  kind={st.differenceMinutes > 0 ? "loss" : "good"}
                />
              </span>
            </li>
          ))}
        </ul>
        <Rows
          rows={[
            { label: "Materials against the quotes", value: moneyGapText(data.materialsGapCents) },
            { label: "Extras against the quotes", value: moneyGapText(data.extrasGapCents) },
          ]}
        />
      </div>
    </Card>
  );
}
