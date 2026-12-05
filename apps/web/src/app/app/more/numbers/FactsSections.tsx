import {
  formatCents,
  scaleBars,
  type LostReasonsResult,
  type OverReasonsResult,
  type SourceWinsResult,
} from "@benchbook/engine";
import { LOST_LABELS, OVER_LABELS, SOURCE_LABELS } from "@/lib/facts";
import { countText, PERIOD_PHRASES, type Period } from "@/lib/numbers";
import { formatMinutes } from "@/lib/quotes";
import { Card } from "@/ui";
import { Bar, Figure, Figures } from "./Parts";
import s from "./numbers.module.css";

type Row = { key: string; name: string; figure: string; percent: number };

/** One list of bars: a name, its figure in words, and the bar for the eye. Nothing is drawn for a zero. */
function BarList({ label, rows, kind }: { label: string; rows: Row[]; kind: "good" | "loss" }) {
  return (
    <ul className={s.bars} aria-label={label}>
      {rows.map((r) => (
        <li className={s.bar} key={r.key}>
          <span className={s.barHead}>
            <span className={s.barName}>{r.name}</span>
            <span className={s.barFigure}>{r.figure}</span>
          </span>
          <Bar percent={r.percent} kind={kind} />
        </li>
      ))}
    </ul>
  );
}

/** Why quotes were lost: each reason with its quotes and the money they stood for. */
export function LostSection({ data, period }: { data: LostReasonsResult; period: Period }) {
  if (data.lost === 0) {
    return (
      <Card title="Why quotes were lost">
        <p className={s.sentence}>
          No quote was lost {PERIOD_PHRASES[period]}. When one is, and you say why, the reasons show
          up here.
        </p>
      </Card>
    );
  }
  const shown = data.byReason.filter((r) => r.quotes > 0);
  const list = [
    ...shown.map((r) => ({ key: r.reason, name: LOST_LABELS[r.reason], ...r })),
    ...(data.noReason.quotes > 0
      ? [{ key: "none", name: "No reason given", ...data.noReason }]
      : []),
  ];
  const widths = scaleBars(list.map((r) => r.quotes));
  const rows: Row[] = list.map((r, i) => ({
    key: r.key,
    name: r.name,
    figure: `${countText(r.quotes, "quote", "quotes")}, ${formatCents(r.valueCents)}`,
    percent: widths[i]!,
  }));
  const given = data.lost - data.noReason.quotes;
  return (
    <Card title="Why quotes were lost">
      <div className="stack">
        <p className={s.sentence}>
          You lost {countText(data.lost, "quote", "quotes")} {PERIOD_PHRASES[period]}, worth{" "}
          {formatCents(data.lostValueCents)} in all.
          {given === 0 ? " No reason was given for any of them." : ""}
        </p>
        <BarList label="Why quotes were lost" rows={rows} kind="loss" />
        <p className={s.quiet}>
          A quote that ran out of time has no reason. To fill this in, say why when you mark a quote
          as declined.
        </p>
      </div>
    </Card>
  );
}

/** Why jobs ran over: how many, the time over, and each reason with its jobs and time. */
export function OverSection({ data, period }: { data: OverReasonsResult; period: Period }) {
  if (data.ranOver === 0) {
    return (
      <Card title="Why jobs ran over">
        <p className={s.sentence}>
          {data.jobs === 0
            ? "Close out a job that took longer than quoted, say why, and the reasons show up here."
            : `No job ran over its quoted time ${PERIOD_PHRASES[period]}.`}
        </p>
      </Card>
    );
  }
  const list = [
    ...data.byReason
      .filter((r) => r.jobs > 0)
      .map((r) => ({ key: r.reason, name: OVER_LABELS[r.reason], ...r })),
    ...(data.noReason.jobs > 0 ? [{ key: "none", name: "No reason given", ...data.noReason }] : []),
  ];
  const widths = scaleBars(list.map((r) => r.minutesOver));
  const rows: Row[] = list.map((r, i) => ({
    key: r.key,
    name: r.name,
    figure: `${countText(r.jobs, "job", "jobs")}, ${formatMinutes(r.minutesOver)} over`,
    percent: widths[i]!,
  }));
  return (
    <Card title="Why jobs ran over">
      <div className="stack">
        <p className={s.sentence}>
          {countText(data.ranOver, "job", "jobs")} of {data.jobs} ran over its quoted time{" "}
          {PERIOD_PHRASES[period]}.
        </p>
        <Figures label="Jobs that ran over">
          <Figure label="Jobs over" value={String(data.ranOver)} note={`Out of ${data.jobs}`} />
          <Figure
            label="Time over"
            value={formatMinutes(data.minutesOver)}
            note="More than quoted, all together"
          />
        </Figures>
        <BarList label="Why jobs ran over" rows={rows} kind="loss" />
      </div>
    </Card>
  );
}

/** Where your work comes from: quotes won and lost, money won and the win rate, by source. */
export function SourcesSection({ data, period }: { data: SourceWinsResult; period: Period }) {
  const list = [
    ...data.bySource
      .filter((r) => r.won + r.lost > 0)
      .map((r) => ({ key: r.source, name: SOURCE_LABELS[r.source], ...r })),
    ...(data.noSource.won + data.noSource.lost > 0
      ? [{ key: "none", name: "Not said", ...data.noSource }]
      : []),
  ];
  if (list.length === 0) {
    return (
      <Card title="Where your work comes from">
        <p className={s.sentence}>
          No quote was won or lost {PERIOD_PHRASES[period]}. Say where each customer came from and
          this shows which places turn into work.
        </p>
      </Card>
    );
  }
  const onlyUnsaid = list.length === 1 && list[0]!.key === "none";
  return (
    <Card title="Where your work comes from">
      <div className="stack">
        <p className={s.sentence}>
          {onlyUnsaid
            ? "You have not said where your customers came from yet. Add it on a customer and this fills in."
            : `Quotes won and lost ${PERIOD_PHRASES[period]}, by where the customer came from.`}
        </p>
        <ul className={s.bars} aria-label="Where your work comes from">
          {list.map((r) => (
            <li className={s.bar} key={r.key}>
              <span className={s.barHead}>
                <span className={s.barName}>{r.name}</span>
                <span className={s.barFigure}>
                  {r.winRatePercent === null ? "No win rate yet" : `${r.winRatePercent}% won`}
                </span>
              </span>
              {r.winRatePercent === null ? null : <Bar percent={r.winRatePercent} kind="good" />}
              <span className={s.note}>
                Won {r.won}, lost {r.lost}. {formatCents(r.wonValueCents)} won.
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}
