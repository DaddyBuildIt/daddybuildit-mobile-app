// Your numbers. Reads the shop's own records, never writes. Every figure comes
// from the engine (see ../numbers.ts); the words here only name a figure or
// compare two figures the engine gave.
import { scaleBars, type ClosedJobsResult } from "@benchbook/engine";
import { formatCents } from "../calc";
import { computeNumbers } from "../numbers";
import { h } from "../ui/dom";
import { card, linkBtn, notice, pageHeader, stack } from "../ui/kit";
import type { Ctx, View } from "../ui/ctx";
import { minutesText } from "./common";
import { LOST_LABELS, OVER_LABELS, SOURCE_LABELS } from "../labels";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function monthLabel(key: string): string {
  const [y, m] = key.split("-");
  return `${MONTHS[Number(m) - 1] ?? key} ${y}`;
}

/** "3 hours", "1 hour", "12.5 hours". Hours come from the engine, to 2 places. */
function hoursText(hours: number): string {
  return `${Number(hours.toFixed(2))} ${hours === 1 ? "hour" : "hours"}`;
}

function countText(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "14% over", "8% under" or "right on the quote". */
function percentGapText(percent: number): string {
  if (percent > 0) return `${percent}% over`;
  if (percent < 0) return `${-percent}% under`;
  return "right on the quote";
}

function daysText(days: number): string {
  return days === 0 ? "the same day" : days === 1 ? "1 day" : `${days} days`;
}

const perHour = (cents: number) => `${formatCents(cents)} an hour`;

type BarKind = "good" | "loss" | "quoted";

function bar(percent: number, kind: BarKind): HTMLElement {
  const fill = h("span", { class: `bb-num-fill bb-num-fill--${kind}` });
  fill.style.width = `${percent}%`;
  return h("span", { class: "bb-num-track", "aria-hidden": "true" }, fill);
}

function figure(label: string, value: string, note: string): HTMLElement {
  return h(
    "li",
    { class: "bb-num-figure" },
    h("span", { class: "bb-num-label" }, label),
    h("span", { class: "bb-num-value" }, value),
    h("span", { class: "bb-num-note" }, note),
  );
}

function figures(label: string, items: HTMLElement[]): HTMLElement {
  return h("ul", { class: "bb-num-figures", "aria-label": label }, ...items);
}

const sentence = (text: string) => h("p", { class: "bb-num-sentence" }, text);
const quiet = (text: string) => h("p", { class: "bb-num-quiet" }, text);
const sub = (text: string) => h("h3", { class: "bb-num-sub" }, text);

function barList(label: string, items: HTMLElement[]): HTMLElement {
  return h("ul", { class: "bb-num-bars", "aria-label": label }, ...items);
}

function barItem(name: string, figureText: string, ...rest: (HTMLElement | null)[]): HTMLElement {
  return h(
    "li",
    { class: "bb-num-bar" },
    h(
      "span",
      { class: "bb-num-barhead" },
      h("span", { class: "bb-num-barname" }, name),
      h("span", { class: "bb-num-barfigure" }, figureText),
    ),
    ...rest,
  );
}

function section(id: string, title: string, children: (HTMLElement | null)[]): HTMLElement {
  const el = card([h("h2", {}, title), h("div", { class: "bb-stack" }, ...children)]);
  el.id = id;
  return el;
}

function emptySection(id: string, title: string, words: string, to: string, label: string) {
  return section(id, title, [
    sentence(words),
    linkBtn(label, to, { variant: "secondary", block: true }),
  ]);
}

function unavailable(id: string, title: string) {
  return section(id, title, [
    notice(
      "info",
      "This part could not be worked out",
      "One of the numbers saved here is one the engine would not use. Your data is safe and unchanged.",
    ),
  ]);
}

// ---- what an hour really paid ----------------------------------------------

function hourPaid(data: ClosedJobsResult, shopRateCents: number | null): HTMLElement {
  const id = "num-hour";
  const title = "What an hour really paid";
  if (data.jobs === 0) {
    return emptySection(
      id,
      title,
      "Finish your first job and this fills in. It shows what each hour of your time paid after materials and extras, and which kinds of work pay best.",
      "jobs",
      "Go to your jobs",
    );
  }
  const hour = data.hourPaidCents;
  const vs =
    hour === null || shopRateCents === null
      ? null
      : hour > shopRateCents
        ? "above"
        : hour < shopRateCents
          ? "below"
          : "at";
  const jobs = countText(data.jobs, "finished job", "finished jobs");
  const months = data.byMonth.slice(-6);
  const monthWidths = scaleBars(months.map((m) => m.hourPaidCents ?? 0));
  const kindWidths = scaleBars(data.byKind.map((k) => k.hourPaidCents ?? 0));
  const below = data.byKind.filter((k) => k.versusShopRate === "below");

  const parts: (HTMLElement | null)[] = [
    figures("What an hour paid", [
      figure(
        "Each hour paid",
        hour === null ? "-" : formatCents(hour),
        "After materials and extras.",
      ),
      figure(
        "Your shop rate",
        shopRateCents === null ? "Not set" : formatCents(shopRateCents),
        shopRateCents === null ? "Set it to compare." : "An hour.",
      ),
    ]),
    sentence(
      hour === null
        ? `You have ${jobs} so far, but none has time logged on it, so there is no hourly number yet. Log your time on the next job.`
        : `Over ${jobs} you worked ${hoursText(data.totalHours)}. ${
            vs === "above"
              ? "That pays more than your shop rate."
              : vs === "below"
                ? "That pays less than your shop rate. See which kinds of work pull it down below."
                : vs === "at"
                  ? "That is right at your shop rate."
                  : "Set your shop rate to see how this compares."
          }`,
    ),
    data.jobsWithTime < data.jobs
      ? quiet(
          `${countText(data.jobs - data.jobsWithTime, "job has", "jobs have")} no time logged, so ${
            data.jobs - data.jobsWithTime === 1 ? "it is" : "they are"
          } left out of the hours.`,
        )
      : null,
  ];

  if (months.length > 0) {
    parts.push(
      sub("Month by month"),
      barList(
        "What an hour paid each month",
        months.map((m, i) =>
          barItem(
            monthLabel(m.month),
            m.hourPaidCents === null
              ? `No time logged (${countText(m.jobs, "job", "jobs")})`
              : `${perHour(m.hourPaidCents)}${m.hourPaidCents < 0 ? ", lost money" : ""} (${countText(m.jobs, "job", "jobs")})`,
            bar(monthWidths[i]!, m.hourPaidCents !== null && m.hourPaidCents < 0 ? "loss" : "good"),
          ),
        ),
      ),
      quiet("Each month is the jobs you finished in it. One job can swing a month."),
    );
  }

  parts.push(
    sub("Kinds of work, best first"),
    barList(
      "What an hour paid by kind of work",
      data.byKind.map((k, i) =>
        barItem(
          k.kindName ?? "No kind of work",
          `${k.hourPaidCents === null ? "No time logged" : perHour(k.hourPaidCents)} (${countText(k.jobs, "job", "jobs")})`,
          bar(kindWidths[i]!, k.hourPaidCents !== null && k.hourPaidCents < 0 ? "loss" : "good"),
          k.versusShopRate === "below"
            ? h("span", { class: "bb-num-mark bb-num-mark--warn" }, "Pays less than your shop rate")
            : k.versusShopRate === "above"
              ? h("span", { class: "bb-num-mark" }, "Pays more than your shop rate")
              : k.versusShopRate === "same"
                ? h("span", { class: "bb-num-mark" }, "Right at your shop rate")
                : null,
        ),
      ),
    ),
    quiet(
      below.length > 0
        ? `${below.map((k) => k.kindName ?? "Jobs with no kind").join(", ")} ${below.length === 1 ? "pays" : "pay"} less than an hour of your shop costs. Look at ${below.length === 1 ? "its" : "their"} prices before you quote again.`
        : shopRateCents === null
          ? "Set your shop rate and each kind of work is marked against it."
          : "Every kind of work with time logged pays at least your shop rate.",
    ),
  );
  return section(id, title, parts);
}

// ---- where the hours go ----------------------------------------------------

function stages(data: ClosedJobsResult): HTMLElement {
  const id = "num-stages";
  const title = "Where the hours go";
  if (data.byStage.length === 0) {
    return emptySection(
      id,
      title,
      "Log your time on a job and finish it, and this fills in. It shows each stage of your work, what you quoted for it and what it really took.",
      "jobs",
      "Go to your jobs",
    );
  }
  const widths = scaleBars(data.byStage.flatMap((s) => [s.quotedMinutes, s.actualMinutes]));
  const worst = data.worstStage;
  const parts: (HTMLElement | null)[] = [
    sentence(
      `${
        data.hoursVsQuotedPercent === null
          ? `You logged ${hoursText(data.totalHours)} on these jobs.`
          : `You logged ${hoursText(data.totalHours)} on these jobs, ${percentGapText(data.hoursVsQuotedPercent)} compared with what you quoted.`
      } ${
        worst
          ? `${worst.stage} ran over the most: ${minutesText(worst.differenceMinutes)} more than quoted, across ${countText(worst.jobs, "job", "jobs")}. Quote more time for it next time.`
          : "No stage ran over its quote."
      }`,
    ),
    worst
      ? linkBtn("See what your jobs taught you", "suggestions", {
          variant: "secondary",
          block: true,
        })
      : null,
    barList(
      "Quoted time and real time by stage",
      data.byStage.map((s, i) =>
        h(
          "li",
          { class: "bb-num-bar" },
          h(
            "span",
            { class: "bb-num-barhead" },
            h("span", { class: "bb-num-barname" }, s.stage),
            h(
              "span",
              { class: "bb-num-barfigure" },
              s.percentOver === null
                ? "Not quoted"
                : s.differenceMinutes === 0
                  ? "On the quote"
                  : percentGapText(s.percentOver),
            ),
          ),
          h(
            "span",
            { class: "bb-num-barline" },
            h("span", { class: "bb-num-barlabel" }, `Quoted ${minutesText(s.quotedMinutes)}`),
            bar(widths[i * 2]!, "quoted"),
          ),
          h(
            "span",
            { class: "bb-num-barline" },
            h("span", { class: "bb-num-barlabel" }, `Took ${minutesText(s.actualMinutes)}`),
            bar(widths[i * 2 + 1]!, s.differenceMinutes > 0 ? "loss" : "good"),
          ),
        ),
      ),
    ),
  ];
  return section(id, title, parts);
}

// ---- the rest, from the numbers the engine worked out ------------------------

export function numbersView(ctx: Ctx): View {
  const data = computeNumbers(ctx.store.state, ctx.now());
  const parts: (HTMLElement | null)[] = [
    pageHeader("Your numbers", "What your own jobs and quotes say.", {
      text: "More",
      hash: "more",
    }),
  ];

  parts.push(
    data.closedJobs
      ? hourPaid(data.closedJobs, data.shopRateCents)
      : unavailable("num-hour", "What an hour really paid"),
    data.closedJobs ? stages(data.closedJobs) : unavailable("num-stages", "Where the hours go"),
    quotesSection(data),
    lostSection(data),
    overSection(data),
    sourceSection(data),
    bookedSection(data),
    rateSection(data),
    quiet("Nothing on this page changes your quotes, your jobs or your shop rate."),
  );
  return stack(parts);
}

function quotesSection(data: ReturnType<typeof computeNumbers>): HTMLElement {
  const id = "num-quotes";
  const title = "How quotes end";
  const q = data.quotes;
  if (!q) return unavailable(id, title);
  if (q.won + q.waiting + q.lost === 0) {
    return emptySection(
      id,
      title,
      "Lock your first quote and this fills in. It shows how many quotes your customers say yes or no to, how long they take and how much is waiting on an answer.",
      "quotes",
      "Go to your quotes",
    );
  }
  return section(id, title, [
    sentence(
      `${q.won === 0 ? "No quote has been approved yet." : `${countText(q.won, "quote has", "quotes have")} been approved.`}${
        q.waiting > 0
          ? ` ${formatCents(q.waitingValueCents)} is waiting on an answer. A friendly nudge can help.`
          : ""
      }${q.lost > 0 ? ` ${countText(q.lost, "quote was", "quotes were")} lost.` : ""}`,
    ),
    figures("How your quotes ended", [
      figure("Won", String(q.won), "Customer said yes."),
      figure("Lost", String(q.lost), "Customer said no."),
      figure(
        "Win rate",
        q.winRatePercent === null ? "-" : `${q.winRatePercent}%`,
        q.winRatePercent === null ? "Needs one won or lost quote." : "Won out of won and lost.",
      ),
      figure("Waiting", String(q.waiting), "Locked, no answer yet."),
      figure(
        "Value waiting",
        formatCents(q.waitingValueCents),
        `Across ${countText(q.waiting, "quote", "quotes")}.`,
      ),
      figure(
        "Days to a yes",
        q.medianDaysToYes === null ? "-" : daysText(q.medianDaysToYes),
        q.medianDaysToYes === null
          ? "Needs one approved quote."
          : "The middle time from locked to yes.",
      ),
    ]),
    linkBtn("Open your quotes", "quotes", { variant: "secondary", block: true }),
  ]);
}

function lostSection(data: ReturnType<typeof computeNumbers>): HTMLElement {
  const id = "num-lost";
  const title = "Why quotes were lost";
  const r = data.lostReasons;
  if (!r) return unavailable(id, title);
  if (r.lost === 0) {
    return section(id, title, [
      sentence(
        "No quote has been lost yet. When a customer says no, you can note why, and the reasons show up here.",
      ),
    ]);
  }
  const line = (name: string, quotes: number, cents: number) =>
    barItem(name, `${countText(quotes, "quote", "quotes")} · ${formatCents(cents)}`);
  const items = r.byReason
    .filter((x) => x.quotes > 0)
    .map((x) => line(LOST_LABELS[x.reason], x.quotes, x.valueCents));
  if (r.noReason.quotes > 0)
    items.push(line("No reason given", r.noReason.quotes, r.noReason.valueCents));
  return section(id, title, [
    sentence(
      `${countText(r.lost, "quote was", "quotes were")} lost, worth ${formatCents(r.lostValueCents)} in all.`,
    ),
    barList("Why quotes were lost", items),
  ]);
}

function overSection(data: ReturnType<typeof computeNumbers>): HTMLElement {
  const id = "num-over";
  const title = "Why jobs ran over";
  const r = data.overReasons;
  if (!r) return unavailable(id, title);
  if (r.jobs === 0) {
    return emptySection(
      id,
      title,
      "Finish your first job and this fills in. When a job runs over, you can note why.",
      "jobs",
      "Go to your jobs",
    );
  }
  if (r.ranOver === 0) {
    return section(id, title, [
      sentence("No finished job has run over its quoted time. Nice work."),
    ]);
  }
  const line = (name: string, jobs: number, minutes: number) =>
    barItem(name, `${countText(jobs, "job", "jobs")} · ${minutesText(minutes)} over`);
  const items = r.byReason
    .filter((x) => x.jobs > 0)
    .map((x) => line(OVER_LABELS[x.reason], x.jobs, x.minutesOver));
  if (r.noReason.jobs > 0)
    items.push(line("No reason given", r.noReason.jobs, r.noReason.minutesOver));
  return section(id, title, [
    sentence(
      `${countText(r.ranOver, "job ran", "jobs ran")} over its quoted time, by ${minutesText(r.minutesOver)} in all.`,
    ),
    barList("Why jobs ran over", items),
  ]);
}

function sourceSection(data: ReturnType<typeof computeNumbers>): HTMLElement {
  const id = "num-source";
  const title = "Where your work comes from";
  const r = data.winsBySource;
  if (!r) return unavailable(id, title);
  const rows = [
    ...r.bySource.map((x) => ({ name: SOURCE_LABELS[x.source], o: x })),
    { name: "Not said", o: r.noSource },
  ].filter((x) => x.o.won + x.o.lost > 0);
  if (rows.length === 0) {
    return section(id, title, [
      sentence(
        "Nothing to show yet. Once quotes are won or lost, and you say where each customer came from, you will see which places bring in the most work.",
      ),
    ]);
  }
  return section(id, title, [
    sentence("Quotes won and lost, by where the customer came from."),
    barList(
      "Where your work comes from",
      rows.map(({ name, o }) =>
        barItem(
          name,
          o.winRatePercent === null ? "no win rate yet" : `${o.winRatePercent}% won`,
          h(
            "span",
            { class: "bb-num-barline" },
            h(
              "span",
              { class: "bb-num-barlabel" },
              `${o.won} won, ${o.lost} lost · ${formatCents(o.wonValueCents)} won`,
            ),
          ),
        ),
      ),
    ),
  ]);
}

function bookedSection(data: ReturnType<typeof computeNumbers>): HTMLElement {
  const id = "num-booked";
  const title = "Work booked";
  const b = data.workBooked;
  if (!b) return unavailable(id, title);
  if (b.bookedMinutes === 0 && b.moneyToComeCents === 0) {
    return emptySection(
      id,
      title,
      "Nothing is booked right now. When a customer approves a quote, the work and the money to come show up here.",
      "quotes",
      "Go to your quotes",
    );
  }
  return section(id, title, [
    sentence(
      b.weeksBooked === null
        ? "You have work booked, but no time was logged in the last 4 weeks, so there is no pace to measure it against. Log your time as you go."
        : `At the pace you logged over the last 4 weeks (${hoursText(b.paceHoursPerWeek)} a week), you are booked for about ${b.weeksBooked} ${b.weeksBooked === 1 ? "week" : "weeks"}.`,
    ),
    figures("Work booked", [
      figure("Hours booked", hoursText(b.bookedHours), "Left on open jobs and approved quotes."),
      figure(
        "Weeks of work",
        b.weeksBooked === null ? "-" : String(b.weeksBooked),
        "At your recent pace.",
      ),
      figure("Money to come", formatCents(b.moneyToComeCents), "Price less deposits you logged."),
    ]),
    quiet("Money to come is the price of your open jobs before materials and extras."),
    linkBtn("Open your jobs", "jobs", { variant: "secondary", block: true }),
  ]);
}

function rateSection(data: ReturnType<typeof computeNumbers>): HTMLElement {
  const id = "num-rate";
  const title = "Shop rate check";
  const r = data.rateCheck;
  if (!r) return unavailable(id, title);
  const link = linkBtn("Open your shop rate", "shoprate", { variant: "secondary", block: true });
  const note = quiet(
    "Only time you log on jobs in the app counts here. Paid hours are the hours you can charge a customer for. Nothing on this page changes your shop rate.",
  );
  if (r.state === "no_rate") {
    return section(id, title, [
      sentence(
        "Set your shop rate first. Then this shows whether it fits the hours you really work.",
      ),
      link,
    ]);
  }
  if (r.state === "not_enough") {
    return section(id, title, [
      sentence(
        `Not enough yet. This needs time logged in at least ${r.weeksNeeded} of the last 8 weeks, and you have ${r.weeksWithTime}. Keep logging your time on jobs.`,
      ),
      figures("What your shop rate assumes", [
        figure("Your rate assumes", hoursText(r.assumedPaidHoursPerWeek), "Paid hours a week."),
      ]),
      note,
      link,
    ]);
  }
  const higher = r.differenceCents > 0;
  return section(id, title, [
    sentence(
      higher
        ? `You log fewer paid hours than your rate assumes. At the hours you really log, an hour would have to cost ${formatCents(r.rateAtLoggedHoursCents)} to cover your overhead and pay. Your rate now is ${formatCents(r.currentRateCents)}.`
        : `You log as many paid hours as your rate assumes, or more, so your rate of ${formatCents(r.currentRateCents)} an hour is enough to cover your overhead and pay.`,
    ),
    figures("Your shop rate against your logged hours", [
      figure("Your rate assumes", hoursText(r.assumedPaidHoursPerWeek), "Paid hours a week."),
      figure("You logged", hoursText(r.loggedPaidHoursPerWeek), "A week, over the last 8 weeks."),
      figure("Rate at those hours", formatCents(r.rateAtLoggedHoursCents), "An hour."),
    ]),
    note,
    link,
  ]);
}
