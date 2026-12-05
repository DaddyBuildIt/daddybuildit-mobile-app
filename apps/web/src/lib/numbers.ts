import type {
  ChangeFollowUp,
  ClosedJobsResult,
  FollowUp,
  LostReasonsResult,
  OverReasonsResult,
  QuoteOutcomesResult,
  ShopRateCheckResult,
  SourceWinsResult,
  VersusRate,
  WorkBookedResult,
} from "@benchbook/engine";

/**
 * Shop numbers: the shapes the API sends and the screens read. No money or time
 * math here: every figure comes from `@benchbook/engine`. The words only compare
 * two numbers the engine already gave, or name them.
 */

export const PERIODS = ["90d", "year", "all"] as const;
export type Period = (typeof PERIODS)[number];

export const PERIOD_LABELS: Record<Period, string> = {
  "90d": "Last 90 days",
  year: "Last 12 months",
  all: "All time",
};

/** "in the last 90 days", for a sentence. */
export const PERIOD_PHRASES: Record<Period, string> = {
  "90d": "in the last 90 days",
  year: "in the last 12 months",
  all: "so far",
};

export function readPeriod(value: string | null | undefined): Period {
  return PERIODS.find((p) => p === value) ?? "90d";
}

/** A quote to follow up: the engine's figures with who and what, which are only names. */
export interface FollowUpView extends FollowUp {
  title: string;
  customerName: string | null;
}

/** A change to a job that has waited on the customer: it links to the job, not the quote. */
export interface ChangeFollowUpView extends ChangeFollowUp {
  /** The job's title. */
  title: string;
  customerName: string | null;
}

export interface FollowUpsView {
  /** Quotes only. A change to a job is listed in `changes`. */
  count: number;
  /** Quotes only: a change's money is never added here. */
  valueCents: number;
  /** Oldest first. */
  quotes: FollowUpView[];
  /** Changes to a job out with the customer for more than 5 days, oldest first. */
  changes: ChangeFollowUpView[];
  /** What those changes would add to (or take from) the jobs' prices. Not money waiting. */
  changesDifferenceCents: number;
}

/** What GET /api/v1/numbers/kind/[id] sends: the closed jobs of one kind of work. */
export interface KindNumbersView {
  kind: { id: string; name: string };
  shopRateCents: number | null;
  /** Closed jobs of this kind. */
  jobs: number;
  jobsWithTime: number;
  /** What an hour paid across them. Null when none has time logged. */
  hourPaidCents: number | null;
  versusShopRate: VersusRate | null;
  /** The stage that lost the most minutes, null when none ran over. */
  worstStage: { stage: string; differenceMinutes: number; percentOver: number | null } | null;
}

export type ShopRateCheckView = ShopRateCheckResult | { state: "no_rate" };

/** What GET /api/v1/numbers sends. */
export interface NumbersView {
  period: Period;
  /** The shop's current hourly rate, whole cents, or null when none is set. */
  shopRateCents: number | null;
  closedJobs: ClosedJobsResult;
  quotes: QuoteOutcomesResult;
  workBooked: WorkBookedResult;
  /** Quotes sent more than 5 days ago with no answer. Always as of now. */
  followUps: FollowUpsView;
  shopRateCheck: ShopRateCheckView;
  /** How many weeks of logged time the work-booked pace and the rate check look at. */
  weeks: { pace: number; rateCheck: number };
  /** Quotes lost in the period, by why the customer said no. */
  lostReasons: LostReasonsResult;
  /** Jobs closed in the period that ran over, by why, with the minutes over. */
  overReasons: OverReasonsResult;
  /** Won value and win rate in the period, by where the customer came from. */
  sources: SourceWinsResult;
}

/** "2026-11" as "Nov 2026". Months come from the server in the shop's time zone. */
export function monthLabel(key: string): string {
  const [y, m] = key.split("-");
  const names = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return `${names[Number(m) - 1] ?? key} ${y}`;
}

/** "3 hours", "1 hour", "12.5 hours". Hours come from the engine, to 2 places. */
export function hoursText(hours: number): string {
  const text = String(Number(hours.toFixed(2)));
  return `${text} ${hours === 1 ? "hour" : "hours"}`;
}

export function countText(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "14% over", "8% under" or "right on the quote". */
export function percentGapText(percent: number): string {
  if (percent > 0) return `${percent}% over`;
  if (percent < 0) return `${-percent}% under`;
  return "right on the quote";
}

/** "the same day", "1 day" or "4 days". */
export function daysText(days: number): string {
  return days === 0 ? "the same day" : days === 1 ? "1 day" : `${days} days`;
}

/** "Waited 1 day", "Waited 8 days". */
export function waitedText(days: number): string {
  return `Waited ${days === 1 ? "1 day" : `${days} days`}`;
}
