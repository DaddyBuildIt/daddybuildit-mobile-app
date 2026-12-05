import { EngineError } from "./errors";
import {
  computeClosedJobInsights,
  versus,
  type ClosedJobFigures,
  type VersusRate,
} from "./insights";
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
}

export interface ThisWeekResult {
  /** Minutes logged in the last 7 days. */
  minutesLogged: number;
  /** The same in hours, 2 places. */
  hoursLogged: number;
  waiting: { count: number; valueCents: number };
  followUps: { count: number; valueCents: number };
  finished: { count: number; firstJobId: string | null };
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
  const rate =
    o.shopRateCents === null || o.shopRateCents === undefined ? null : (o.shopRateCents as number);
  const hourPaidCents = closed.hourPaidCents;
  return {
    minutesLogged: toSafe(minutes, "minutes logged"),
    hoursLogged: scaledToNumber(roundDiv(minutes * 100n, 60n), 2, "hours"),
    waiting,
    followUps: { count: followUps.count, valueCents: followUps.valueCents },
    finished: { count: finished.length, firstJobId: finished[0] ?? null },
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
