import { EngineError } from "./errors";
import { readCents, requireArray, requireObject, roundDiv, toSafe } from "./numbers";

/**
 * Shop numbers, part 2: how the shop's quotes end. Counts and sums only.
 * Win rate is won over won plus lost. Days to a yes is the middle (median)
 * time from first sent to approved, in whole days.
 */

export type QuoteState = "sent" | "approved" | "declined" | "expired" | "cancelled";

export interface QuoteFigures {
  /** Drafts are not quotes the customer has seen, so they are left out by the caller. */
  status: QuoteState;
  kindId: string | null;
  kindName: string | null;
  /** The price of the latest sent version, whole cents. */
  priceCents: number;
  /** When the quote was first sent, in milliseconds since 1970. */
  firstSentAtMs: number | null;
  /** When the customer said yes, in milliseconds since 1970. Null when not recorded. */
  approvedAtMs: number | null;
}

export interface QuoteOutcomes {
  waiting: number;
  won: number;
  /** Declined or expired. */
  lost: number;
  cancelled: number;
  waitingValueCents: number;
  wonValueCents: number;
  /** won / (won + lost), whole percent, half up. Null when none is won or lost. */
  winRatePercent: number | null;
  /** Middle number of days from sent to approved. Null when no approved quote has both times. */
  medianDaysToYes: number | null;
}

export interface QuoteKindOutcomes extends QuoteOutcomes {
  kindId: string | null;
  kindName: string | null;
}

export interface QuoteOutcomesResult extends QuoteOutcomes {
  byKind: QuoteKindOutcomes[];
}

const DAY_MS = 86_400_000n;
const STATES: readonly string[] = ["sent", "approved", "declined", "expired", "cancelled"];

interface Row {
  status: QuoteState;
  price: bigint;
  kindId: string | null;
  kindName: string | null;
  elapsedMs: bigint | null;
}

function readRow(raw: unknown, i: number): Row {
  const f = `quotes[${i}]`;
  const o = requireObject(raw, f);
  if (typeof o.status !== "string" || !STATES.includes(o.status)) {
    throw new EngineError("INVALID_INPUT", `${f}.status is not a status a sent quote can have.`, f);
  }
  const ms = (v: unknown, field: string): bigint | null => {
    if (v === null || v === undefined) return null;
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
      throw new EngineError("INVALID_INPUT", `${f}.${field} must be a time in milliseconds.`, f);
    }
    return BigInt(v);
  };
  const sent = ms(o.firstSentAtMs, "firstSentAtMs");
  const approved = ms(o.approvedAtMs, "approvedAtMs");
  const elapsed = sent !== null && approved !== null ? approved - sent : null;
  const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
  return {
    status: o.status as QuoteState,
    price: readCents(o.priceCents, `${f}.priceCents`),
    kindId: text(o.kindId),
    kindName: text(o.kindName),
    elapsedMs: elapsed === null ? null : elapsed < 0n ? 0n : elapsed,
  };
}

function count(rows: Row[]): QuoteOutcomes {
  let waiting = 0;
  let won = 0;
  let lost = 0;
  let cancelled = 0;
  let waitingValue = 0n;
  let wonValue = 0n;
  const waits: bigint[] = [];
  for (const r of rows) {
    if (r.status === "sent") {
      waiting += 1;
      waitingValue += r.price;
    } else if (r.status === "approved") {
      won += 1;
      wonValue += r.price;
      if (r.elapsedMs !== null) waits.push(r.elapsedMs);
    } else if (r.status === "cancelled") {
      cancelled += 1;
    } else {
      lost += 1;
    }
  }
  waits.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let medianMs: bigint | null = null;
  if (waits.length > 0) {
    const mid = Math.floor(waits.length / 2);
    medianMs = waits.length % 2 === 1 ? waits[mid]! : roundDiv(waits[mid - 1]! + waits[mid]!, 2n);
  }
  return {
    waiting,
    won,
    lost,
    cancelled,
    waitingValueCents: toSafe(waitingValue, "waiting value"),
    wonValueCents: toSafe(wonValue, "won value"),
    winRatePercent:
      won + lost === 0
        ? null
        : toSafe(roundDiv(BigInt(won) * 100n, BigInt(won + lost)), "win rate"),
    medianDaysToYes: medianMs === null ? null : toSafe(roundDiv(medianMs, DAY_MS), "days"),
  };
}

export function computeQuoteOutcomes(input: { quotes: QuoteFigures[] }): QuoteOutcomesResult {
  const o = requireObject(input, "input");
  const rows = requireArray(o.quotes, "quotes").map(readRow);
  const kinds = new Map<string, Row[]>();
  for (const r of rows) kinds.set(r.kindId ?? "", [...(kinds.get(r.kindId ?? "") ?? []), r]);
  const byKind = [...kinds.values()]
    .map((list) => ({ kindId: list[0]!.kindId, kindName: list[0]!.kindName, ...count(list) }))
    .sort(
      (a, b) =>
        b.won + b.lost + b.waiting - (a.won + a.lost + a.waiting) ||
        (a.kindName ?? "").localeCompare(b.kindName ?? ""),
    );
  return { ...count(rows), byKind };
}
