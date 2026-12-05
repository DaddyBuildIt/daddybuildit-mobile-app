import { computeShopRate, type ShopRateInput } from "./shop-rate";
import {
  PERCENT_PLACES,
  QUANTITY_PLACES,
  readDecimal,
  readWhole,
  requireArray,
  requireObject,
  roundDiv,
  scaledToNumber,
} from "./numbers";

/**
 * Shop numbers, part 4: does the shop rate match the hours really logged.
 * The rate assumes hours a week x billable share are paid hours. This compares
 * that with the time logged on jobs, and runs the engine's own shop rate with
 * the billable share replaced. It never changes the stored rate.
 */

export interface ShopRateCheckInput {
  shopRate: ShopRateInput;
  /** Minutes logged in each of the last 8 weeks, any order. */
  weeklyMinutes: number[];
}

export type ShopRateCheckResult =
  | {
      state: "not_enough";
      /** Weeks (of those given) that have any time logged. */
      weeksWithTime: number;
      /** Weeks with time needed before there is an answer. */
      weeksNeeded: number;
      assumedPaidHoursPerWeek: number;
    }
  | {
      state: "ok";
      weeksWithTime: number;
      weeksNeeded: number;
      /** hours a week x billable share, 2 places. What the shop rate assumes. */
      assumedPaidHoursPerWeek: number;
      /** Logged minutes over all the weeks given, as hours a week, 2 places. */
      loggedPaidHoursPerWeek: number;
      /** The billable share the logged hours make, capped at 100, 2 places. */
      billablePercentAtLoggedHours: number;
      /** The shop rate the engine works out at that share. */
      rateAtLoggedHoursCents: number;
      /** The current shop rate. */
      currentRateCents: number;
      /** rate at logged hours - current rate. Above zero: the rate would have to be higher. */
      differenceCents: number;
    };

export const SHOP_RATE_CHECK_WEEKS_NEEDED = 4;

export function computeShopRateCheck(input: ShopRateCheckInput): ShopRateCheckResult {
  const o = requireObject(input, "input");
  const base = computeShopRate(o.shopRate as ShopRateInput);
  const rate = requireObject(o.shopRate, "shopRate");
  const hoursPerWeek = readDecimal(rate.hoursPerWeek, "hoursPerWeek", QUANTITY_PLACES, 168);
  const percent = readDecimal(rate.billablePercent, "billablePercent", PERCENT_PLACES, 100);
  const weeks = requireArray(o.weeklyMinutes, "weeklyMinutes").map((m, i) =>
    readWhole(m, `weeklyMinutes[${i}]`, 100_000_000),
  );
  // Hours (thousandths) x percent (hundredths) is hours x percent x 10^5; hours x percent / 100 in hundredths is that / 10^5.
  const assumed = roundDiv(hoursPerWeek * percent, 100_000n);
  const withTime = weeks.filter((m) => m > 0n).length;
  const common = {
    weeksWithTime: withTime,
    weeksNeeded: SHOP_RATE_CHECK_WEEKS_NEEDED,
    assumedPaidHoursPerWeek: scaledToNumber(assumed, 2, "hours"),
  };
  if (withTime < SHOP_RATE_CHECK_WEEKS_NEEDED) return { state: "not_enough", ...common };

  const logged = weeks.reduce((a, b) => a + b, 0n);
  const n = BigInt(weeks.length);
  // Hours a week in hundredths, and the billable share in hundredths of a percent:
  // logged hours / hours a week x 100 = (logged / n / 60) / (H / 1000) x 100 x 100.
  const loggedHours = roundDiv(logged * 100n, n * 60n);
  let pct = roundDiv(logged * 10_000_000n, n * 60n * hoursPerWeek);
  if (pct > 10_000n) pct = 10_000n;
  if (pct < 1n) pct = 1n;
  const pctNumber = scaledToNumber(pct, 2, "percent");
  const at = computeShopRate({ ...(o.shopRate as ShopRateInput), billablePercent: pctNumber });
  return {
    state: "ok",
    ...common,
    loggedPaidHoursPerWeek: scaledToNumber(loggedHours, 2, "hours"),
    billablePercentAtLoggedHours: pctNumber,
    rateAtLoggedHoursCents: at.rateCents,
    currentRateCents: base.rateCents,
    differenceCents: at.rateCents - base.rateCents,
  };
}
