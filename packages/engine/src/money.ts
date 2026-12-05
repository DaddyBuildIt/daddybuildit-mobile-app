import { EngineError } from "./errors";
import { centsText, MAX_INPUT_CENTS, readCents, readSignedCents, requireArray } from "./numbers";

/**
 * Whole cents as text: 123456 is "$1,234.56", 5 is "$0.05", -500 is "-$5.00"
 * (a plain hyphen-minus before the dollar sign). -0 is "$0.00".
 * Throws EngineError for NaN, Infinity, fractions of a cent or unsafe integers.
 */
export function formatCents(cents: number): string {
  return centsText(BigInt(readSignedCents(cents, "cents")));
}

const MONEY_TEXT = /^(-?)\$?(\d{1,3}(?:,\d{3})+|\d*)(?:\.(\d+))?$/;

/**
 * Money text to whole cents, without ever passing through a float.
 * Accepts, after trimming spaces at the ends: an optional "$", digits (with commas
 * only in correct groups of three), and an optional "." with one or two digits.
 * "1234.5" is 123450, "$1,234.50" is 123450, ".5" is 50, "0" is 0.
 * Throws EngineError: EMPTY_TEXT for blank text, NEGATIVE_MONEY for "-5" or "-$5.00",
 * TOO_MANY_DECIMALS for "1.005", MONEY_TOO_LARGE above $1,000,000,000.00, and
 * INVALID_MONEY_TEXT for anything else ("abc", "1,23", "5.", "$ 5", "1e3", "$-5").
 */
export function parseMoneyToCents(text: string): number {
  if (typeof text !== "string") {
    throw new EngineError("INVALID_TEXT", "Money must be given as text.", "text");
  }
  const t = text.trim();
  if (t === "") throw new EngineError("EMPTY_TEXT", "Enter an amount.", "text");
  const m = MONEY_TEXT.exec(t);
  if (!m) {
    throw new EngineError(
      "INVALID_MONEY_TEXT",
      `"${t}" is not a money amount. Try something like 1234.50.`,
      "text",
    );
  }
  const sign = m[1] ?? "";
  const whole = (m[2] ?? "").replace(/,/g, "");
  const frac = m[3];
  if (whole === "" && frac === undefined) {
    throw new EngineError(
      "INVALID_MONEY_TEXT",
      `"${t}" is not a money amount. Try something like 1234.50.`,
      "text",
    );
  }
  if (frac !== undefined && frac.length > 2) {
    throw new EngineError(
      "TOO_MANY_DECIMALS",
      "Money can have at most 2 decimal places (cents).",
      "text",
    );
  }
  const cents = BigInt(whole === "" ? "0" : whole) * 100n + BigInt((frac ?? "").padEnd(2, "0"));
  if (cents > BigInt(MAX_INPUT_CENTS)) {
    throw new EngineError(
      "MONEY_TOO_LARGE",
      "That amount is more than the $1,000,000,000.00 limit.",
      "text",
    );
  }
  if (sign === "-") {
    throw new EngineError("NEGATIVE_MONEY", "Money cannot be below zero.", "text");
  }
  return Number(cents);
}

/**
 * Adds whole-cent amounts, so no screen adds money itself (expenses, deposits).
 * Each amount is checked like any other money input (whole cents, zero or more, at most
 * $1,000,000,000.00; a hole in the list is MISSING_FIELD), and a total over
 * $1,000,000,000.00 throws MONEY_TOO_LARGE, so the total can be passed to any other engine
 * function. An empty list is 0.
 */
export function sumCents(values: number[]): number {
  const list = requireArray(values, "values");
  let total = 0n;
  list.forEach((v, i) => {
    total += readCents(v, `values[${i}]`);
  });
  if (total > BigInt(MAX_INPUT_CENTS)) {
    throw new EngineError(
      "MONEY_TOO_LARGE",
      `These amounts add up to ${centsText(total)}, more than the $1,000,000,000.00 limit.`,
      "values",
    );
  }
  return Number(total);
}

/**
 * How much a price moved: after - before, in whole cents (below zero when it went down).
 * Both are checked like any other money input. For a change to a job: the total the
 * customer approved before, and the new one (engine 1.1.0).
 */
export function changeInCents(beforeCents: number, afterCents: number): number {
  const before = readCents(beforeCents, "beforeCents");
  const after = readCents(afterCents, "afterCents");
  const diff = Number(after - before);
  return diff === 0 ? 0 : diff;
}
