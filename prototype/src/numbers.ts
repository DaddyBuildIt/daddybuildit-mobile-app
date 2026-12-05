// Your numbers: hands the shop's own records to the engine's insights
// functions and gives back what they work out. It only reads the state.
//
// Every definition (what an hour paid, the worst stage, the shop rate check,
// weeks booked) is the engine's, so the phone and the full app agree. What is
// done here is only getting records into the engine's shape: picking the
// records, turning logged seconds into whole minutes, and counting which week
// a day of logged time falls in. There is no price, rate or margin arithmetic.
import {
  computeClosedJobInsights,
  computeQuoteOutcomes,
  computeShopRateCheck,
  computeWorkBooked,
  isEngineError,
  type BookedJob,
  type ClosedJobFigures,
  type ClosedJobsResult,
  type QuoteFigures,
  type QuoteOutcomesResult,
  type ShopRateCheckResult,
  type WorkBookedResult,
} from "@benchbook/engine";
import {
  computeJobCloseout,
  minutesByStage,
  quotedMinutes,
  rateInputOf,
  secondsByStage,
  sumCents,
  totalSeconds,
  tryRate,
} from "./calc";
import type { AppState, Job, Quote, QuoteVersion } from "./types";

/** Weeks of logged time behind the pace, and behind the shop rate check. Same as the full app. */
export const PACE_WEEKS = 4;
export const RATE_CHECK_WEEKS = 8;

export type RateCheckView = ShopRateCheckResult | { state: "no_rate" };

/** Each part is null when the engine could not work it out, so one bad record never hides the rest. */
export interface NumbersData {
  shopRateCents: number | null;
  closedJobs: ClosedJobsResult | null;
  quotes: QuoteOutcomesResult | null;
  workBooked: WorkBookedResult | null;
  rateCheck: RateCheckView | null;
}

const DAY_MS = 86_400_000;

function attempt<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch (e) {
    // Only a number the engine refuses is handled. Anything else is a real fault.
    if (isEngineError(e)) return null;
    throw e;
  }
}

/** "2026-11" in the phone's own time, or null for a time that cannot be read. */
function monthKey(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function minutesFromSeconds(seconds: number): number {
  return Math.round(seconds / 60);
}

function closedJobFigures(jobs: Job[]): ClosedJobFigures[] {
  const out: ClosedJobFigures[] = [];
  const closed = jobs
    .filter((j) => j.status === "closed" && j.closeout)
    .sort((a, b) => (a.closeout!.closedAt < b.closeout!.closedAt ? -1 : 1));
  for (const job of closed) {
    const c = job.closeout!;
    const month = monthKey(c.closedAt);
    if (!month) continue;
    // The same close-out figures the finish screen used for this job.
    const view = attempt(() => computeJobCloseout(job, c.priceCents, c.feePercent, c.rate));
    if (!view) continue;
    out.push({
      priceCents: c.priceCents,
      quotedMinutesByStage: quotedMinutes(job),
      actualMinutesByStage: minutesByStage(secondsByStage(job)),
      quotedMaterialsCents: job.quotedMaterialsCents,
      quotedExtrasCents: job.quotedExtrasCents,
      actualMaterialsCents: view.materialsCents,
      actualExtrasCents: view.otherCents,
      kindId: job.kind.trim() || null,
      kindName: job.kind.trim() || null,
      month,
    });
  }
  return out;
}

/** The version the customer saw and decided on: the approved one, else the newest. */
function decidedVersion(q: Quote): QuoteVersion | undefined {
  if (q.approvedAt) {
    const v = q.versions.find((x) => x.n === q.approvedVersion);
    if (v) return v;
  }
  return q.versions[q.versions.length - 1];
}

function timeMs(iso: string | null): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/**
 * Locked quotes are the ones the customer has seen: waiting until approved.
 * The phone version has no way to mark a quote lost, so none is ever lost here.
 */
function quoteFigures(quotes: Quote[]): QuoteFigures[] {
  const out: QuoteFigures[] = [];
  for (const q of quotes) {
    if (q.draft || q.versions.length === 0) continue;
    const v = decidedVersion(q)!;
    out.push({
      status: q.approvedAt ? "approved" : "sent",
      kindId: q.kind.trim() || null,
      kindName: q.kind.trim() || null,
      priceCents: v.result.priceCents,
      firstSentAtMs: timeMs(q.versions[0]!.lockedAt),
      approvedAtMs: timeMs(q.approvedAt),
    });
  }
  return out;
}

function quotedMinutesOf(v: QuoteVersion): number {
  return Math.round(v.result.labourByStage.reduce((a, s) => a + s.minutes, 0));
}

function bookedJobs(jobs: Job[]): BookedJob[] {
  return jobs
    .filter((j) => j.status === "open")
    .map((j) => ({
      quotedMinutes: Math.round(j.quotedStages.reduce((a, s) => a + s.minutes, 0)),
      loggedMinutes: minutesFromSeconds(totalSeconds(j)),
      priceCents: j.quotedPriceCents,
      depositReceivedCents: sumCents(j.deposits),
    }));
}

/** Minutes logged in each of the last `weeks` weeks, newest first. Weeks are 7 days back from today. */
export function weeklyMinutes(jobs: Job[], now: Date, weeks: number): number[] {
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const seconds = new Array<number>(weeks).fill(0);
  for (const job of jobs) {
    for (const e of job.entries) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(e.date);
      if (!m) continue;
      const days = Math.round(
        (today - Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) / DAY_MS,
      );
      if (days < 0) continue;
      const week = Math.floor(days / 7);
      if (week < weeks) seconds[week] = seconds[week]! + e.seconds;
    }
  }
  return seconds.map(minutesFromSeconds);
}

export function computeNumbers(state: AppState, now: Date): NumbersData {
  const rate = tryRate(state.shop.rate);
  const shopRateCents = rate?.rateCents ?? null;
  const jobs = Object.values(state.jobs);
  const quotes = Object.values(state.quotes);
  const weekly = weeklyMinutes(jobs, now, RATE_CHECK_WEEKS);

  const closedJobs = attempt(() =>
    computeClosedJobInsights({ jobs: closedJobFigures(jobs), shopRateCents }),
  );
  const outcomes = attempt(() => computeQuoteOutcomes({ quotes: quoteFigures(quotes) }));
  const workBooked = attempt(() =>
    computeWorkBooked({
      jobs: bookedJobs(jobs),
      approvedQuotesMinutes: quotes
        .filter((q) => q.approvedAt && !q.jobId && !q.draft && q.versions.length > 0)
        .map((q) => quotedMinutesOf(decidedVersion(q)!)),
      recentWeeklyMinutes: weekly.slice(0, PACE_WEEKS),
    }),
  );
  let rateCheck: RateCheckView | null = { state: "no_rate" };
  if (rate) {
    rateCheck = attempt(() =>
      computeShopRateCheck({ shopRate: rateInputOf(state.shop.rate), weeklyMinutes: weekly }),
    );
  }
  return { shopRateCents, closedJobs, quotes: outcomes, workBooked, rateCheck };
}
