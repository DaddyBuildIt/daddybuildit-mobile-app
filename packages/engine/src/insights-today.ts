import { EngineError } from "./errors";
import {
  computeClosedJobInsights,
  versus,
  type ClosedJobFigures,
  type VersusRate,
} from "./insights";
import { computeNearQuoted, type NearQuotedResult, type WatchedJob } from "./insights-watch";
import {
  readCents,
  readWhole,
  requireArray,
  requireObject,
  requireString,
  roundDiv,
  scaledToNumber,
  toSafe,
} from "./numbers";

/**
 * Shop numbers, part 5: the week on Today, and the quotes to follow up.
 * Pure functions. Time is handed in as milliseconds since 1970 (the caller
 * reads the clock once), so a result never depends on the machine's clock or
 * time zone. A day here is 24 hours.
 */

/** A quote sent more than this many whole days ago with no answer is one to follow up. */
export const FOLLOW_UP_AFTER_DAYS = 5;

const DAY_MS = 86_400_000;
const WHOLE_MAX = 100_000_000;

/** A quote still waiting on the customer. */
export interface WaitingQuote {
  id: string;
  /** The price of the newest sent version, whole cents. */
  priceCents: number;
  /** When that version was sent, milliseconds since 1970. */
  sentAtMs: number;
  /**
   * When the customer last opened that version's link, milliseconds since
   * 1970. Null or left out when it was never opened.
   */
  lastOpenedAtMs?: number | null;
  /** How many times the customer opened it. 0 or left out when never. */
  timesOpened?: number;
}

export interface FollowUp {
  id: string;
  priceCents: number;
  /** Whole days since it was sent (a part of a day is dropped). */
  daysWaiting: number;
  /** Whether the customer has opened it at all ("not opened yet" when false). */
  opened: boolean;
  timesOpened: number;
  /** Whole days since the customer last opened it (a part of a day is dropped). Null when never. */
  daysSinceOpened: number | null;
}

export interface FollowUpsResult {
  count: number;
  valueCents: number;
  /** Oldest first, then by id. */
  quotes: FollowUp[];
}

interface Waiting {
  id: string;
  price: bigint;
  sentAtMs: number;
  lastOpenedAtMs: number | null;
  timesOpened: number;
}

function readWaiting(raw: unknown, i: number): Waiting {
  const f = `quotes[${i}]`;
  const o = requireObject(raw, f);
  const sent = o.sentAtMs;
  if (typeof sent !== "number" || !Number.isSafeInteger(sent) || sent < 0) {
    throw new EngineError("INVALID_INPUT", `${f}.sentAtMs must be a time in milliseconds.`, f);
  }
  const last = o.lastOpenedAtMs ?? null;
  if (last !== null && (typeof last !== "number" || !Number.isSafeInteger(last) || last < 0)) {
    throw new EngineError(
      "INVALID_INPUT",
      `${f}.lastOpenedAtMs must be a time in milliseconds.`,
      f,
    );
  }
  const times = Number(readWhole(o.timesOpened ?? 0, `${f}.timesOpened`, WHOLE_MAX));
  if (times > 0 !== (last !== null)) {
    throw new EngineError(
      "INVALID_INPUT",
      `${f} must have both a last opening and a count above 0, or neither.`,
      f,
    );
  }
  return {
    id: requireString(o.id, `${f}.id`),
    price: readCents(o.priceCents, `${f}.priceCents`),
    sentAtMs: sent,
    lastOpenedAtMs: last,
    timesOpened: times,
  };
}

function readNow(v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
    throw new EngineError("INVALID_INPUT", "nowMs must be a time in milliseconds.", "nowMs");
  }
  return v;
}

const wholeDays = (nowMs: number, sentAtMs: number): number =>
  Math.max(0, Math.floor((nowMs - sentAtMs) / DAY_MS));

/**
 * Quotes sent more than `FOLLOW_UP_AFTER_DAYS` whole days ago with no answer,
 * oldest first, each saying whether the customer has opened it and how many
 * whole days ago they last did.
 */
export function computeFollowUps(input: {
  quotes: WaitingQuote[];
  nowMs: number;
}): FollowUpsResult {
  const o = requireObject(input, "input");
  const now = readNow(o.nowMs);
  const waiting = requireArray(o.quotes, "quotes").map(readWaiting);
  const late = waiting
    .filter((q) => wholeDays(now, q.sentAtMs) > FOLLOW_UP_AFTER_DAYS)
    .sort((a, b) => a.sentAtMs - b.sentAtMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let value = 0n;
  for (const q of late) value += q.price;
  return {
    count: late.length,
    valueCents: toSafe(value, "follow-up value"),
    quotes: late.map((q) => ({
      id: q.id,
      priceCents: toSafe(q.price, "price"),
      daysWaiting: wholeDays(now, q.sentAtMs),
      opened: q.lastOpenedAtMs !== null,
      timesOpened: q.timesOpened,
      daysSinceOpened: q.lastOpenedAtMs === null ? null : wholeDays(now, q.lastOpenedAtMs),
    })),
  };
}

// ---------------------------------------------------------------------------
// Changes to a job that wait on the customer
// ---------------------------------------------------------------------------

export interface WaitingChange {
  /** The job the change is to. */
  jobId: string;
  /** The change order. */
  id: string;
  /** The change's new price minus the price the job is on, whole cents. Below zero for a lower price. */
  differenceCents: number;
  /** When the change was sent, milliseconds since 1970. */
  sentAtMs: number;
}

export interface ChangeFollowUp {
  id: string;
  jobId: string;
  differenceCents: number;
  /** Whole days since it was sent (a part of a day is dropped). */
  daysWaiting: number;
}

export interface ChangeFollowUpsResult {
  count: number;
  /**
   * What the late changes would add to (or take from) the jobs' prices, summed. This is
   * never money waiting: the jobs are already won at the price they are on.
   */
  differenceCents: number;
  /** Oldest first, then by id. */
  changes: ChangeFollowUp[];
}

/**
 * Changes to a job sent more than `FOLLOW_UP_AFTER_DAYS` whole days ago with no
 * answer, oldest first: the same rule as a quote. Their money is a difference
 * to a price the job already has, so it is kept apart from the money waiting.
 */
export function computeChangeFollowUps(input: {
  changes: WaitingChange[];
  nowMs: number;
}): ChangeFollowUpsResult {
  const o = requireObject(input, "input");
  const now = readNow(o.nowMs);
  const rows = requireArray(o.changes, "changes").map((raw, i) => {
    const f = `changes[${i}]`;
    const c = requireObject(raw, f);
    const sent = c.sentAtMs;
    if (typeof sent !== "number" || !Number.isSafeInteger(sent) || sent < 0) {
      throw new EngineError("INVALID_INPUT", `${f}.sentAtMs must be a time in milliseconds.`, f);
    }
    if (typeof c.differenceCents !== "number" || !Number.isSafeInteger(c.differenceCents)) {
      throw new EngineError("INVALID_INPUT", `${f}.differenceCents must be whole cents.`, f);
    }
    return {
      id: requireString(c.id, `${f}.id`),
      jobId: requireString(c.jobId, `${f}.jobId`),
      differenceCents: c.differenceCents,
      sentAtMs: sent,
      days: wholeDays(now, sent),
    };
  });
  const late = rows
    .filter((c) => c.days > FOLLOW_UP_AFTER_DAYS)
    .sort((a, b) => a.sentAtMs - b.sentAtMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let total = 0n;
  for (const c of late) total += BigInt(c.differenceCents);
  return {
    count: late.length,
    differenceCents: toSafe(total, "change difference"),
    changes: late.map((c) => ({
      id: c.id,
      jobId: c.jobId,
      differenceCents: c.differenceCents,
      daysWaiting: c.days,
    })),
  };
}

export interface ThisWeekInput {
  nowMs: number;
  /** Minutes of each time entry logged in the last 7 days. */
  loggedMinutes: number[];
  /** Every quote still waiting on the customer. */
  waitingQuotes: WaitingQuote[];
  /** Jobs that are done but not closed out, the one to open first leading. */
  finishedJobIds: string[];
  /** Jobs closed in the last 90 days. */
  closedJobs: ClosedJobFigures[];
  /** The shop's current hourly rate, whole cents, or null when none is set. */
  shopRateCents: number | null;
  /** Open and in-progress jobs, for those close to their quoted time. Left out means none. */
  runningJobs?: WatchedJob[];
  /** Changes to a job that are out with the customer. Left out means none. */
  waitingChanges?: WaitingChange[];
}

export interface ThisWeekResult {
  /** Minutes logged in the last 7 days. */
  minutesLogged: number;
  /** The same in hours, 2 places. */
  hoursLogged: number;
  waiting: { count: number; valueCents: number };
  followUps: { count: number; valueCents: number };
  finished: { count: number; firstJobId: string | null };
  /** Running jobs with a stage at NEAR_QUOTED_PERCENT of its quoted time or more, not yet over it. */
  nearQuoted: { count: number; firstJobId: string | null };
  /**
   * Changes to a job out with the customer for more than FOLLOW_UP_AFTER_DAYS days. Their money
   * is a difference to the job's price, never added to `waiting` or `followUps`.
   */
  changeFollowUps: { count: number; differenceCents: number; firstJobId: string | null };
  /**
   * What an hour paid over the jobs closed in the last 90 days, as the numbers
   * screen works it. Null until one job is closed in that time.
   */
  hourPaid: {
    jobs: number;
    /** Null when none of those jobs has time logged. */
    hourPaidCents: number | null;
    versusShopRate: VersusRate | null;
    shopRateCents: number | null;
  } | null;
}

export function computeThisWeek(input: ThisWeekInput): ThisWeekResult {
  const o = requireObject(input, "input");
  let minutes = 0n;
  requireArray(o.loggedMinutes, "loggedMinutes").forEach((m, i) => {
    minutes += readWhole(m, `loggedMinutes[${i}]`, WHOLE_MAX);
  });
  const waitingQuotes = requireArray(o.waitingQuotes, "waitingQuotes");
  const waiting = computeWaiting(waitingQuotes);
  const followUps = computeFollowUps({
    quotes: o.waitingQuotes as WaitingQuote[],
    nowMs: o.nowMs as number,
  });
  const finished = requireArray(o.finishedJobIds, "finishedJobIds").map((id, i) =>
    requireString(id, `finishedJobIds[${i}]`),
  );
  const closed = computeClosedJobInsights({
    jobs: o.closedJobs as ClosedJobFigures[],
    shopRateCents: o.shopRateCents as number | null,
  });
  const near: NearQuotedResult = computeNearQuoted({
    jobs: (o.runningJobs as WatchedJob[] | undefined) ?? [],
  });
  const changes = computeChangeFollowUps({
    changes: (o.waitingChanges as WaitingChange[] | undefined) ?? [],
    nowMs: o.nowMs as number,
  });
  const rate =
    o.shopRateCents === null || o.shopRateCents === undefined ? null : (o.shopRateCents as number);
  const hourPaidCents = closed.hourPaidCents;
  return {
    minutesLogged: toSafe(minutes, "minutes logged"),
    hoursLogged: scaledToNumber(roundDiv(minutes * 100n, 60n), 2, "hours"),
    waiting,
    followUps: { count: followUps.count, valueCents: followUps.valueCents },
    finished: { count: finished.length, firstJobId: finished[0] ?? null },
    nearQuoted: { count: near.count, firstJobId: near.firstJobId },
    changeFollowUps: {
      count: changes.count,
      differenceCents: changes.differenceCents,
      firstJobId: changes.changes[0]?.jobId ?? null,
    },
    hourPaid:
      closed.jobs === 0
        ? null
        : {
            jobs: closed.jobs,
            hourPaidCents,
            versusShopRate: versus(hourPaidCents, rate),
            shopRateCents: rate,
          },
  };
}

function computeWaiting(raw: unknown[]): { count: number; valueCents: number } {
  const rows = raw.map(readWaiting);
  let value = 0n;
  for (const q of rows) value += q.price;
  return { count: rows.length, valueCents: toSafe(value, "waiting value") };
}
