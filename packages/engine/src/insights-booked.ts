import {
  readCents,
  readWhole,
  requireArray,
  requireObject,
  roundDiv,
  scaledToNumber,
  toSafe,
} from "./numbers";

/**
 * Shop numbers, part 3: work booked. Minutes are whole. A job never counts
 * below zero minutes left, even when it has run past its quote.
 */

export interface BookedJob {
  quotedMinutes: number;
  loggedMinutes: number;
  priceCents: number;
  /** The deposit the maker marked received, 0 when none. */
  depositReceivedCents: number;
}

export interface WorkBookedInput {
  /** Open and in-progress jobs. */
  jobs: BookedJob[];
  /**
   * Jobs that are done but not yet closed out. Their work is finished, so only
   * their money counts. Left out means none.
   */
  finishedJobs?: BookedJob[];
  /** Approved quotes that have no job yet. */
  approvedQuotesMinutes: number[];
  /** Minutes logged in each recent week, any order. Normally 4 weeks. */
  recentWeeklyMinutes: number[];
}

export interface WorkBookedResult {
  /** Minutes left on open jobs plus the quoted minutes of approved quotes with no job. */
  bookedMinutes: number;
  /** The same in hours, 2 places. */
  bookedHours: number;
  /** Hours a week over the recent weeks, 2 places. */
  paceHoursPerWeek: number;
  /** Booked time at the recent pace, in weeks to 1 place. Null when the pace is zero. */
  weeksBooked: number | null;
  /** Price minus the deposit received, over open and in-progress jobs, never below zero per job. */
  moneyToComeCents: number;
  /** How many jobs are done but not yet closed out. */
  finishedJobs: number;
  /** Price minus the deposit received over those finished jobs, never below zero per job. A line of its own. */
  finishedMoneyToComeCents: number;
}

const WHOLE_MINUTES_MAX = 100_000_000;

export function computeWorkBooked(input: WorkBookedInput): WorkBookedResult {
  const o = requireObject(input, "input");
  let booked = 0n;
  let toCome = 0n;
  requireArray(o.jobs, "jobs").forEach((raw, i) => {
    const f = `jobs[${i}]`;
    const j = requireObject(raw, f);
    const quoted = readWhole(j.quotedMinutes, `${f}.quotedMinutes`, WHOLE_MINUTES_MAX);
    const logged = readWhole(j.loggedMinutes, `${f}.loggedMinutes`, WHOLE_MINUTES_MAX);
    const price = readCents(j.priceCents, `${f}.priceCents`);
    const deposit = readCents(j.depositReceivedCents, `${f}.depositReceivedCents`);
    if (quoted > logged) booked += quoted - logged;
    if (price > deposit) toCome += price - deposit;
  });
  let finishedToCome = 0n;
  const finished = o.finishedJobs === undefined ? [] : requireArray(o.finishedJobs, "finishedJobs");
  finished.forEach((raw, i) => {
    const f = `finishedJobs[${i}]`;
    const j = requireObject(raw, f);
    const price = readCents(j.priceCents, `${f}.priceCents`);
    const deposit = readCents(j.depositReceivedCents, `${f}.depositReceivedCents`);
    if (price > deposit) finishedToCome += price - deposit;
  });
  requireArray(o.approvedQuotesMinutes, "approvedQuotesMinutes").forEach((m, i) => {
    booked += readWhole(m, `approvedQuotesMinutes[${i}]`, WHOLE_MINUTES_MAX);
  });
  const weeks = requireArray(o.recentWeeklyMinutes, "recentWeeklyMinutes").map((m, i) =>
    readWhole(m, `recentWeeklyMinutes[${i}]`, WHOLE_MINUTES_MAX),
  );
  const logged = weeks.reduce((a, b) => a + b, 0n);
  const n = BigInt(weeks.length);
  // hours a week = minutes / weeks / 60, in hundredths.
  const pace = n === 0n ? 0n : roundDiv(logged * 100n, n * 60n);
  // weeks = booked / (logged / n), in tenths.
  const weeksBooked = logged === 0n ? null : roundDiv(booked * n * 10n, logged);
  return {
    bookedMinutes: toSafe(booked, "booked minutes"),
    bookedHours: scaledToNumber(roundDiv(booked * 100n, 60n), 2, "hours"),
    paceHoursPerWeek: scaledToNumber(pace, 2, "hours"),
    weeksBooked: weeksBooked === null ? null : scaledToNumber(weeksBooked, 1, "weeks"),
    moneyToComeCents: toSafe(toCome, "money to come"),
    finishedJobs: finished.length,
    finishedMoneyToComeCents: toSafe(finishedToCome, "money to come on finished jobs"),
  };
}
