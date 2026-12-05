import { EngineError } from "./errors";
import type { QuoteState } from "./insights-quotes";
import { readCents, requireArray, requireObject, roundDiv, toSafe } from "./numbers";
import { readStageMinutes } from "./stages";

/**
 * Shop numbers, part 6: what the facts collected with one tap say. Why quotes
 * were lost, why jobs ran over, and how well each place customers come from
 * turns into work. Counts and sums only, then at most one division, rounded
 * half away from zero like the rest of the shop numbers. These are not
 * pricing, so ENGINE_VERSION does not move with them.
 *
 * Each list of codes below is the same list the database checks (migration
 * 0008). A code the engine does not know is refused, never guessed.
 */

export const LOST_REASONS = [
  "price",
  "timing",
  "went_elsewhere",
  "no_answer",
  "changed_mind",
  "other",
] as const;
export type LostReason = (typeof LOST_REASONS)[number];

export const OVER_REASONS = [
  "underestimated",
  "customer_changes",
  "materials",
  "rework",
  "interruptions",
  "other",
] as const;
export type OverReason = (typeof OVER_REASONS)[number];

export const CUSTOMER_SOURCES = [
  "word_of_mouth",
  "repeat",
  "website",
  "social",
  "marketplace",
  "show_or_market",
  "other",
] as const;
export type CustomerSource = (typeof CUSTOMER_SOURCES)[number];

function readCode<T extends string>(
  list: readonly T[],
  value: unknown,
  field: string,
  what: string,
): T | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !(list as readonly string[]).includes(value)) {
    throw new EngineError("INVALID_INPUT", `${field} is not ${what} the engine knows.`, field);
  }
  return value as T;
}

const STATES: readonly string[] = ["sent", "approved", "declined", "expired", "cancelled"];

function readState(value: unknown, field: string): QuoteState {
  if (typeof value !== "string" || !STATES.includes(value)) {
    throw new EngineError(
      "INVALID_INPUT",
      `${field} is not a status a sent quote can have.`,
      field,
    );
  }
  return value as QuoteState;
}

// ---------------------------------------------------------------------------
// Why quotes were lost
// ---------------------------------------------------------------------------

/** A sent quote, as `computeQuoteOutcomes` reads it, with the reason it was lost, if one was given. */
export interface LostQuoteFigures {
  /**
   * A quote that has a job is "approved" here, whatever its own status says,
   * and "cancelled" when the job was cancelled (the caller decides).
   */
  status: QuoteState;
  /** The price of the latest sent version, whole cents. */
  priceCents: number;
  lostReason?: LostReason | null;
}

export interface ReasonCount {
  quotes: number;
  valueCents: number;
}

export interface LostReasonsResult {
  /** Lost quotes: declined or expired, the same count as `computeQuoteOutcomes`. */
  lost: number;
  lostValueCents: number;
  /** Every reason in the fixed order of LOST_REASONS, zeros included. */
  byReason: ({ reason: LostReason } & ReasonCount)[];
  /** Lost with no reason given (every expired quote, and a declined one the maker gave none for). */
  noReason: ReasonCount;
}

/**
 * Lost quotes counted by why they were lost, with the price of each summed.
 * Only declined and expired quotes are lost; a reason on any other quote is
 * not counted (the database allows one only on a declined quote).
 */
export function computeLostReasons(input: { quotes: LostQuoteFigures[] }): LostReasonsResult {
  const o = requireObject(input, "input");
  const counts = new Map<LostReason | null, { n: number; value: bigint }>();
  let lost = 0;
  let value = 0n;
  requireArray(o.quotes, "quotes").forEach((raw, i) => {
    const f = `quotes[${i}]`;
    const q = requireObject(raw, f);
    const status = readState(q.status, `${f}.status`);
    const price = readCents(q.priceCents, `${f}.priceCents`);
    const reason = readCode(LOST_REASONS, q.lostReason, `${f}.lostReason`, "a reason");
    if (status !== "declined" && status !== "expired") return;
    lost += 1;
    value += price;
    const key = status === "declined" ? reason : null;
    const c = counts.get(key) ?? { n: 0, value: 0n };
    c.n += 1;
    c.value += price;
    counts.set(key, c);
  });
  const out = (key: LostReason | null): ReasonCount => {
    const c = counts.get(key);
    return { quotes: c?.n ?? 0, valueCents: toSafe(c?.value ?? 0n, "lost value") };
  };
  return {
    lost,
    lostValueCents: toSafe(value, "lost value"),
    byReason: LOST_REASONS.map((reason) => ({ reason, ...out(reason) })),
    noReason: out(null),
  };
}

// ---------------------------------------------------------------------------
// Why jobs ran over
// ---------------------------------------------------------------------------

/** A closed job's minutes by stage, from its close-out, with the reason it ran over, if one was given. */
export interface OverJobFigures {
  quotedMinutesByStage: Record<string, number>;
  actualMinutesByStage: Record<string, number>;
  overReason?: OverReason | null;
}

export interface OverCount {
  jobs: number;
  /** Actual minus quoted minutes, summed over these jobs, then rounded once to whole minutes. */
  minutesOver: number;
}

export interface OverReasonsResult {
  /** Every closed job looked at. */
  jobs: number;
  /** Jobs whose actual minutes, over every stage, were more than their quoted minutes. */
  ranOver: number;
  minutesOver: number;
  /** Every reason in the fixed order of OVER_REASONS, zeros included. */
  byReason: ({ reason: OverReason } & OverCount)[];
  /** Jobs that ran over with no reason given. */
  noReason: OverCount;
}

const sumOf = (m: Map<string, bigint>): bigint => [...m.values()].reduce((a, b) => a + b, 0n);

/**
 * Closed jobs that ran over, counted by why, with the minutes over summed.
 * A job ran over when its actual minutes over every stage were more than its
 * quoted minutes (the same totals the close-out compares). A job that did not
 * run over is not counted under any reason, even if one was given. Minutes are
 * summed exactly (thousandths), then rounded once to whole minutes.
 */
export function computeOverReasons(input: { jobs: OverJobFigures[] }): OverReasonsResult {
  const o = requireObject(input, "input");
  const counts = new Map<OverReason | null, { n: number; over: bigint }>();
  let looked = 0;
  let ranOver = 0;
  let over = 0n;
  requireArray(o.jobs, "jobs").forEach((raw, i) => {
    const f = `jobs[${i}]`;
    const j = requireObject(raw, f);
    const quoted = sumOf(readStageMinutes(j.quotedMinutesByStage, `${f}.quotedMinutesByStage`));
    const actual = sumOf(readStageMinutes(j.actualMinutesByStage, `${f}.actualMinutesByStage`));
    const reason = readCode(OVER_REASONS, j.overReason, `${f}.overReason`, "a reason");
    looked += 1;
    if (actual <= quoted) return;
    ranOver += 1;
    over += actual - quoted;
    const c = counts.get(reason) ?? { n: 0, over: 0n };
    c.n += 1;
    c.over += actual - quoted;
    counts.set(reason, c);
  });
  const minutes = (thousandths: bigint) => toSafe(roundDiv(thousandths, 1000n), "minutes over");
  const out = (key: OverReason | null): OverCount => {
    const c = counts.get(key);
    return { jobs: c?.n ?? 0, minutesOver: minutes(c?.over ?? 0n) };
  };
  return {
    jobs: looked,
    ranOver,
    minutesOver: minutes(over),
    byReason: OVER_REASONS.map((reason) => ({ reason, ...out(reason) })),
    noReason: out(null),
  };
}

// ---------------------------------------------------------------------------
// Won value and win rate by where the customer came from
// ---------------------------------------------------------------------------

/** A sent quote, as `computeQuoteOutcomes` reads it, with where its customer came from. */
export interface SourceQuoteFigures {
  /**
   * A quote that has a job is "approved" here, whatever its own status says,
   * and "cancelled" when the job was cancelled (the caller decides).
   */
  status: QuoteState;
  priceCents: number;
  /** Null for a quote with no customer, or a customer the maker gave no source for. */
  customerSource?: CustomerSource | null;
}

export interface SourceOutcome {
  won: number;
  /** Declined or expired. */
  lost: number;
  wonValueCents: number;
  /** won / (won + lost), whole percent, half up. Null when none is won or lost. */
  winRatePercent: number | null;
}

export interface SourceWinsResult {
  /** Every source in the fixed order of CUSTOMER_SOURCES, zeros included. */
  bySource: ({ source: CustomerSource } & SourceOutcome)[];
  /** Quotes with no customer, or whose customer has no source. */
  noSource: SourceOutcome;
}

/**
 * Won value and win rate by where the customer came from. Won and lost are
 * counted as `computeQuoteOutcomes` counts them: waiting and cancelled quotes
 * are in neither. Win rate is won over won plus lost: counts first, one
 * division, half up to a whole percent.
 */
export function computeWinsBySource(input: { quotes: SourceQuoteFigures[] }): SourceWinsResult {
  const o = requireObject(input, "input");
  const rows = new Map<CustomerSource | null, { won: number; lost: number; value: bigint }>();
  requireArray(o.quotes, "quotes").forEach((raw, i) => {
    const f = `quotes[${i}]`;
    const q = requireObject(raw, f);
    const status = readState(q.status, `${f}.status`);
    const price = readCents(q.priceCents, `${f}.priceCents`);
    const source = readCode(CUSTOMER_SOURCES, q.customerSource, `${f}.customerSource`, "a source");
    const r = rows.get(source) ?? { won: 0, lost: 0, value: 0n };
    if (status === "approved") {
      r.won += 1;
      r.value += price;
    } else if (status === "declined" || status === "expired") {
      r.lost += 1;
    }
    rows.set(source, r);
  });
  const out = (key: CustomerSource | null): SourceOutcome => {
    const r = rows.get(key) ?? { won: 0, lost: 0, value: 0n };
    return {
      won: r.won,
      lost: r.lost,
      wonValueCents: toSafe(r.value, "won value"),
      winRatePercent:
        r.won + r.lost === 0
          ? null
          : toSafe(roundDiv(BigInt(r.won) * 100n, BigInt(r.won + r.lost)), "win rate"),
    };
  };
  return {
    bySource: CUSTOMER_SOURCES.map((source) => ({ source, ...out(source) })),
    noSource: out(null),
  };
}
