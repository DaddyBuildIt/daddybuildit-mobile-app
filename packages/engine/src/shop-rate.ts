import { EngineError } from "./errors";
import {
  centsText,
  checkUniqueIds,
  formatScaled,
  percentText,
  PERCENT_PLACES,
  QUANTITY_PLACES,
  readCents,
  readDecimal,
  requireArray,
  requireId,
  requireObject,
  requireString,
  roundDiv,
  scaledToNumber,
  toSafe,
} from "./numbers";
import { step, type Working } from "./working";

export interface OverheadLine {
  id: string;
  /** "Rent", "Insurance", "Dust collection power". */
  name: string;
  /** What this costs each month, in whole cents. */
  monthlyCents: number;
}

export interface ShopRateInput {
  overheadLines: OverheadLine[];
  /** The pay the owner wants a year, whole cents. */
  payWantedYearCents: number;
  /** Wages paid to helpers a year, whole cents. Optional, 0 when left out. */
  helperWagesYearCents?: number;
  /** Weeks worked a year: more than 0, at most 52, up to 3 decimal places. */
  weeksPerYear: number;
  /** Hours worked a week: more than 0, at most 168, up to 3 decimal places. */
  hoursPerWeek: number;
  /** Share of those hours that can be charged to a customer: more than 0, at most 100, up to 2 places. */
  billablePercent: number;
}

export interface ShopRateResult {
  /** The hourly shop rate, whole cents. */
  rateCents: number;
  monthlyOverheadCents: number;
  yearlyOverheadCents: number;
  payWantedYearCents: number;
  helperWagesYearCents: number;
  /** weeks x hours x billable percent. Exact, but may carry many decimals; show it to 2 places. */
  billableHoursPerYear: number;
  /** Yearly overhead / billable hours, rounded half up to the cent. */
  overheadPerHourCents: number;
  /** Helper wages / billable hours, rounded half up to the cent (0 with no helpers). */
  helperWagesPerHourCents: number;
  /** rateCents - overheadPerHourCents - helperWagesPerHourCents, so the shares always add up to the rate. */
  payPerHourCents: number;
  working: Working;
}

// Weeks and hours are thousandths, the billable percent is hundredths of a percent.
// weeks x hours x percent / 100 is therefore at scale 10^3 x 10^3 x 10^2 x 10^2 = 10^10.
const HOURS_SCALE = 10n ** 10n;

export function computeShopRate(input: ShopRateInput): ShopRateResult {
  const o = requireObject(input, "input");
  const lines = requireArray(o.overheadLines, "overheadLines").map((raw, i) => {
    const f = `overheadLines[${i}]`;
    const l = requireObject(raw, f);
    return {
      id: requireId(l.id, `${f}.id`),
      name: requireString(l.name, `${f}.name`),
      monthly: readCents(l.monthlyCents, `${f}.monthlyCents`),
    };
  });
  checkUniqueIds(
    lines.map((l) => l.id),
    "overheadLines",
  );
  const pay = readCents(o.payWantedYearCents, "payWantedYearCents");
  const helpers =
    o.helperWagesYearCents === undefined || o.helperWagesYearCents === null
      ? 0n
      : readCents(o.helperWagesYearCents, "helperWagesYearCents");
  const weeks = readDecimal(o.weeksPerYear, "weeksPerYear", QUANTITY_PLACES, 52);
  const hours = readDecimal(o.hoursPerWeek, "hoursPerWeek", QUANTITY_PLACES, 168);
  const pct = readDecimal(o.billablePercent, "billablePercent", PERCENT_PLACES, 100);

  const monthly = lines.reduce((a, l) => a + l.monthly, 0n);
  const yearly = monthly * 12n;
  const hoursScaled = weeks * hours * pct;
  if (hoursScaled === 0n) {
    throw new EngineError(
      "ZERO_BILLABLE_HOURS",
      "You need some billable hours to get a rate. Weeks, hours and the billable share must all be more than zero.",
      "billablePercent",
    );
  }
  const total = yearly + pay + helpers;
  const rate = roundDiv(total * HOURS_SCALE, hoursScaled);
  const ovhHr = roundDiv(yearly * HOURS_SCALE, hoursScaled);
  const helpHr = roundDiv(helpers * HOURS_SCALE, hoursScaled);
  const payHr = rate - ovhHr - helpHr;

  // Exact (at most 10 places), so "rate = total / hours" in the working gives the rate shown.
  const hoursText = formatScaled(hoursScaled, 10) + " hours";
  const working: Working = [];
  const itemised = lines.length
    ? lines.map((l) => `${centsText(l.monthly)} ${l.name}`.trim()).join(" + ")
    : "no overhead entered";
  working.push(step("Overhead each month", itemised, centsText(monthly)));
  working.push(step("Overhead each year", `${centsText(monthly)} x 12`, centsText(yearly)));
  working.push(
    step(
      "Billable hours a year",
      `${formatScaled(weeks, 3)} weeks x ${formatScaled(hours, 3)} hours x ${percentText(pct)} billable`,
      hoursText,
    ),
  );
  const parts = [`${centsText(yearly)} overhead`, `${centsText(pay)} pay`];
  if (helpers > 0n) parts.push(`${centsText(helpers)} helper wages`);
  working.push(
    step("Shop rate", `(${parts.join(" + ")}) / ${hoursText}`, `${centsText(rate)} an hour`),
  );
  working.push(
    step("Overhead per hour", `${centsText(yearly)} / ${hoursText}`, `${centsText(ovhHr)} an hour`),
  );
  if (helpers > 0n) {
    working.push(
      step(
        "Helper wages per hour",
        `${centsText(helpers)} / ${hoursText}`,
        `${centsText(helpHr)} an hour`,
      ),
    );
    working.push(
      step(
        "Pay per hour",
        `${centsText(rate)} - ${centsText(ovhHr)} overhead - ${centsText(helpHr)} helper wages`,
        `${centsText(payHr)} an hour`,
      ),
    );
  } else {
    working.push(
      step(
        "Pay per hour",
        `${centsText(rate)} - ${centsText(ovhHr)} overhead`,
        `${centsText(payHr)} an hour`,
      ),
    );
  }

  return {
    rateCents: toSafe(rate, "shop rate"),
    monthlyOverheadCents: toSafe(monthly, "monthly overhead"),
    yearlyOverheadCents: toSafe(yearly, "yearly overhead"),
    payWantedYearCents: toSafe(pay, "pay"),
    helperWagesYearCents: toSafe(helpers, "helper wages"),
    billableHoursPerYear: scaledToNumber(hoursScaled, 10, "billable hours"),
    overheadPerHourCents: toSafe(ovhHr, "overhead per hour"),
    helperWagesPerHourCents: toSafe(helpHr, "helper wages per hour"),
    payPerHourCents: toSafe(payHr, "pay per hour"),
    working,
  };
}
