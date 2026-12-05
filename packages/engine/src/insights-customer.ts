import { EngineError } from "./errors";
import {
  computeClosedJobInsights,
  versus,
  type ClosedJobFigures,
  type VersusRate,
} from "./insights";
import type { QuoteState } from "./insights-quotes";
import { readCents, requireArray, requireObject, requireString, toSafe } from "./numbers";

/**
 * Shop numbers, part 6: one customer's history. Their sent quotes by how they
 * ended, their closed jobs, the total billed, and what an hour paid across the
 * closed jobs. "What an hour paid" is the numbers screen's own definition (sums
 * first, then one division), so a customer's figure and the shop's agree.
 */

export interface CustomerQuote {
  id: string;
  title: string;
  /** Drafts are left out by the caller: only quotes the customer has seen. */
  status: QuoteState;
  /** The price of the newest sent version, whole cents. */
  priceCents: number;
  /** When it was first sent, milliseconds since 1970. */
  sentAtMs: number;
}

export interface CustomerJob {
  id: string;
  title: string;
  /** When the job was closed out, milliseconds since 1970. */
  closedAtMs: number;
  figures: ClosedJobFigures;
}

export interface CustomerHistoryInput {
  quotes: CustomerQuote[];
  jobs: CustomerJob[];
  /** The shop's current hourly rate, whole cents, or null when none is set. */
  shopRateCents: number | null;
}

export type CustomerQuoteOutcome = "won" | "lost" | "waiting" | "cancelled";

export interface CustomerQuoteRow {
  id: string;
  title: string;
  outcome: CustomerQuoteOutcome;
  priceCents: number;
  sentAtMs: number;
}

export interface CustomerJobRow {
  id: string;
  title: string;
  closedAtMs: number;
  /** What the customer was billed for the job, whole cents. */
  billedCents: number;
  /** What an hour paid on this job. Null when no time was logged. */
  hourPaidCents: number | null;
}

export interface CustomerHistoryResult {
  /** Their sent quotes, newest first. */
  quotes: CustomerQuoteRow[];
  won: number;
  /** Declined or expired. */
  lost: number;
  waiting: number;
  cancelled: number;
  /** Their closed jobs, newest first. */
  jobs: CustomerJobRow[];
  /** The price of every closed job, added up. */
  totalBilledCents: number;
  /** Actual hours on the jobs with time logged, 2 places. */
  totalHours: number;
  /** What an hour paid across the closed jobs. Null when none has time logged. */
  hourPaidCents: number | null;
  versusShopRate: VersusRate | null;
}

const OUTCOME: Record<string, CustomerQuoteOutcome> = {
  sent: "waiting",
  approved: "won",
  declined: "lost",
  expired: "lost",
  cancelled: "cancelled",
};

function time(v: unknown, field: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
    throw new EngineError("INVALID_INPUT", `${field} must be a time in milliseconds.`, field);
  }
  return v;
}

export function computeCustomerHistory(input: CustomerHistoryInput): CustomerHistoryResult {
  const o = requireObject(input, "input");
  const quotes: CustomerQuoteRow[] = requireArray(o.quotes, "quotes").map((raw, i) => {
    const f = `quotes[${i}]`;
    const q = requireObject(raw, f);
    const outcome = typeof q.status === "string" ? OUTCOME[q.status] : undefined;
    if (!outcome) {
      throw new EngineError(
        "INVALID_INPUT",
        `${f}.status is not a status a sent quote can have.`,
        f,
      );
    }
    return {
      id: requireString(q.id, `${f}.id`),
      title: requireString(q.title, `${f}.title`),
      outcome,
      priceCents: toSafe(readCents(q.priceCents, `${f}.priceCents`), "price"),
      sentAtMs: time(q.sentAtMs, `${f}.sentAtMs`),
    };
  });
  quotes.sort((a, b) => b.sentAtMs - a.sentAtMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const jobsIn = requireArray(o.jobs, "jobs").map((raw, i) => {
    const f = `jobs[${i}]`;
    const j = requireObject(raw, f);
    return {
      id: requireString(j.id, `${f}.id`),
      title: requireString(j.title, `${f}.title`),
      closedAtMs: time(j.closedAtMs, `${f}.closedAtMs`),
      figures: j.figures as ClosedJobFigures,
    };
  });
  const rate =
    o.shopRateCents === null || o.shopRateCents === undefined
      ? null
      : toSafe(readCents(o.shopRateCents, "shopRateCents"), "shop rate");
  const all = computeClosedJobInsights({ jobs: jobsIn.map((j) => j.figures), shopRateCents: rate });
  const jobs: CustomerJobRow[] = jobsIn
    .map((j) => {
      const one = computeClosedJobInsights({ jobs: [j.figures], shopRateCents: rate });
      return {
        id: j.id,
        title: j.title,
        closedAtMs: j.closedAtMs,
        billedCents: one.totalPriceCents,
        hourPaidCents: one.hourPaidCents,
      };
    })
    .sort((a, b) => b.closedAtMs - a.closedAtMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const count = (k: CustomerQuoteOutcome) => quotes.filter((q) => q.outcome === k).length;
  return {
    quotes,
    won: count("won"),
    lost: count("lost"),
    waiting: count("waiting"),
    cancelled: count("cancelled"),
    jobs,
    totalBilledCents: all.totalPriceCents,
    totalHours: all.totalHours,
    hourPaidCents: all.hourPaidCents,
    versusShopRate: versus(all.hourPaidCents, rate),
  };
}
