import {
  computeShopRate,
  formatCents,
  isEngineError,
  parseMoneyToCents,
  type ShopRateInput,
  type ShopRateResult,
} from "@benchbook/engine";

/**
 * The shop rate form, in one place for the screen and the server: the
 * limits, the plain-words checks on what a person typed, and the engine
 * call. No money math happens here: money text goes through the engine's
 * `parseMoneyToCents`, and every number comes from `computeShopRate`.
 */

/** The most the form (and the server) will take. Generous, but they catch a slipped key. */
export const SHOP_RATE_LIMITS = {
  /** $1,000,000 a month. */
  monthlyOverheadCents: 100_000_000,
  /** $10,000,000 a year. */
  yearCents: 1_000_000_000,
  weeksPerYear: 52,
  hoursPerWeek: 168,
  billablePercent: 100,
} as const;

/** What the server sends back for the shop's current rate. */
export interface SavedShopRate {
  version: number;
  rateCents: number;
  inputs: ShopRateInput;
  engineVersion: string;
  /** ISO time the version was saved. */
  savedAt: string;
  breakdown: {
    monthlyOverheadCents: number;
    yearlyOverheadCents: number;
    payWantedYearCents: number;
    helperWagesYearCents: number;
    billableHoursPerYear: number;
    overheadPerHourCents: number;
    helperWagesPerHourCents: number;
    payPerHourCents: number;
  } | null;
  working: { label: string; formula: string; value: string }[];
}

export type RateField = "overhead" | "pay" | "helpers" | "weeks" | "hours" | "billable";
export type RateFields = Record<RateField, string>;
export type RateProblems = Partial<Record<RateField, string>>;

/** Which form field a server field name (from an error) belongs to. */
export const SERVER_FIELD: Record<string, RateField> = {
  "overheadLines.0.monthlyCents": "overhead",
  payWantedYearCents: "pay",
  helperWagesYearCents: "helpers",
  weeksPerYear: "weeks",
  hoursPerWeek: "hours",
  billablePercent: "billable",
};

function moneyMessage(code: string): string {
  switch (code) {
    case "EMPTY_TEXT":
      return "Type an amount. Use 0 if there is none.";
    case "NEGATIVE_MONEY":
      return "This cannot be below zero.";
    case "TOO_MANY_DECIMALS":
      return "Use at most 2 decimal places, like 1,100.50.";
    case "MONEY_TOO_LARGE":
      return "That is too large. Check the number.";
    default:
      return "Use numbers only, like 1,100 or $1100.50.";
  }
}

function readMoney(
  text: string,
  max: number,
  maxWords: string,
  blankMeansZero = false,
): { cents?: number; error?: string } {
  if (blankMeansZero && text.trim() === "") return { cents: 0 };
  try {
    const cents = parseMoneyToCents(text);
    if (cents > max) return { error: `That is more than ${maxWords}. Check the number.` };
    return { cents };
  } catch (e) {
    return { error: moneyMessage(isEngineError(e) ? e.code : "") };
  }
}

function readCount(
  text: string,
  options: { places: number; max: number; unit: string; allowPercentSign?: boolean },
): { value?: number; error?: string } {
  let t = text.trim();
  if (options.allowPercentSign && t.endsWith("%")) t = t.slice(0, -1).trim();
  if (t === "") return { error: "This is needed." };
  const m = /^(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || (m[1] === "" && !m[2])) return { error: "Use numbers only, like 40 or 37.5." };
  if ((m[2] ?? "").length > options.places) {
    return {
      error:
        options.places === 1
          ? "Use at most 1 decimal place."
          : `Use at most ${options.places} decimal places.`,
    };
  }
  // The text is plain digits, so this reads exactly what was typed.
  const value = Number(t);
  if (!Number.isFinite(value) || value > options.max) {
    return { error: `This can be at most ${options.max} ${options.unit}.` };
  }
  return { value };
}

/** Turns what was typed into the engine's input, or says what is wrong in plain words. */
export function readShopRateFields(fields: RateFields): {
  input?: ShopRateInput;
  problems: RateProblems;
} {
  const problems: RateProblems = {};
  const overhead = readMoney(
    fields.overhead,
    SHOP_RATE_LIMITS.monthlyOverheadCents,
    "$1,000,000 a month",
  );
  const pay = readMoney(fields.pay, SHOP_RATE_LIMITS.yearCents, "$10,000,000 a year");
  const helpers = readMoney(fields.helpers, SHOP_RATE_LIMITS.yearCents, "$10,000,000 a year", true);
  const weeks = readCount(fields.weeks, {
    places: 3,
    max: SHOP_RATE_LIMITS.weeksPerYear,
    unit: "weeks",
  });
  const hours = readCount(fields.hours, {
    places: 3,
    max: SHOP_RATE_LIMITS.hoursPerWeek,
    unit: "hours",
  });
  const billable = readCount(fields.billable, {
    places: 2,
    max: SHOP_RATE_LIMITS.billablePercent,
    unit: "percent",
    allowPercentSign: true,
  });
  if (overhead.error) problems.overhead = overhead.error;
  if (pay.error) problems.pay = pay.error;
  if (helpers.error) problems.helpers = helpers.error;
  if (weeks.error) problems.weeks = weeks.error;
  if (hours.error) problems.hours = hours.error;
  if (billable.error) problems.billable = billable.error;
  if (Object.keys(problems).length > 0) return { problems };
  return {
    problems,
    input: {
      overheadLines: [{ id: "overhead", name: "Overhead", monthlyCents: overhead.cents! }],
      payWantedYearCents: pay.cents!,
      helperWagesYearCents: helpers.cents!,
      weeksPerYear: weeks.value!,
      hoursPerWeek: hours.value!,
      billablePercent: billable.value!,
    },
  };
}

/** Reads the form and runs the engine: the live number on the screen. */
export function workShopRate(fields: RateFields): {
  input?: ShopRateInput;
  result?: ShopRateResult;
  problems: RateProblems;
} {
  const read = readShopRateFields(fields);
  if (!read.input) return { problems: read.problems };
  try {
    return { input: read.input, result: computeShopRate(read.input), problems: {} };
  } catch (e) {
    if (isEngineError(e)) {
      const field = e.field ? SERVER_FIELD[e.field.replace(/\[(\d+)\]/g, ".$1")] : undefined;
      return { problems: { [field ?? "billable"]: e.message } };
    }
    throw e;
  }
}

/** The text for a form field from saved cents, such as "1,100.00" (the "$" is drawn by the field). */
export const centsToFieldText = (cents: number): string => formatCents(cents).slice(1);

/** The saved inputs as form text. Several overhead lines come back as one total (the engine's). */
export function fieldsFromSaved(saved: SavedShopRate): RateFields {
  const input = saved.inputs;
  const monthly =
    saved.breakdown?.monthlyOverheadCents ?? input.overheadLines[0]?.monthlyCents ?? 0;
  const helpers = input.helperWagesYearCents ?? 0;
  return {
    overhead: centsToFieldText(monthly),
    pay: centsToFieldText(input.payWantedYearCents),
    helpers: helpers === 0 ? "" : centsToFieldText(helpers),
    weeks: String(input.weeksPerYear),
    hours: String(input.hoursPerWeek),
    billable: String(input.billablePercent),
  };
}
