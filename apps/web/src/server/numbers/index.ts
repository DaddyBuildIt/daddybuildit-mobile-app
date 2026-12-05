import "server-only";
import type { Db } from "@benchbook/db";
import {
  computeClosedJobInsights,
  computeQuoteOutcomes,
  computeShopRateCheck,
  computeWorkBooked,
  isEngineError,
} from "@benchbook/engine";
import type { NumbersView, Period, ShopRateCheckView } from "@/lib/numbers";
import { getShopRate } from "@/server/shop-rate";
import { readApprovedMinutes, readBookedJobs, readWeeklyMinutes } from "./booked";
import { followUpsFor } from "./today";
import { readClosedJobs } from "./closed-jobs";
import { readQuotes } from "./quotes";

/**
 * Shop numbers: the answers a shop's own records give. Read only. Every
 * figure is worked by the engine (`computeClosedJobInsights`, `computeQuoteOutcomes`,
 * `computeWorkBooked`, `computeShopRateCheck`, `computeFollowUps`) from rows read inside the caller's
 * transaction, so row security keeps one shop's numbers from another.
 */

/** Weeks of logged time behind the pace and behind the shop rate check. */
export const PACE_WEEKS = 4;
export const RATE_CHECK_WEEKS = 8;

const PERIOD_DAYS: Record<Period, number | null> = { "90d": 90, year: 365, all: null };

export async function shopNumbers(
  tx: Db,
  shop: { id: string; timeZone: string },
  period: Period,
): Promise<NumbersView> {
  const days = PERIOD_DAYS[period];
  const rate = await getShopRate(tx, shop.id);
  const shopRateCents = rate?.rateCents ?? null;

  const closedJobs = computeClosedJobInsights({
    jobs: await readClosedJobs(tx, shop.id, shop.timeZone, days),
    shopRateCents,
  });
  const quotes = computeQuoteOutcomes({ quotes: await readQuotes(tx, shop.id, days) });

  const weekly = await readWeeklyMinutes(tx, shop.id, RATE_CHECK_WEEKS);
  const workBooked = computeWorkBooked({
    jobs: await readBookedJobs(tx, shop.id),
    finishedJobs: await readBookedJobs(tx, shop.id, ["done"]),
    approvedQuotesMinutes: await readApprovedMinutes(tx, shop.id),
    recentWeeklyMinutes: weekly.slice(0, PACE_WEEKS),
  });

  let shopRateCheck: ShopRateCheckView = { state: "no_rate" };
  if (rate) {
    try {
      shopRateCheck = computeShopRateCheck({ shopRate: rate.inputs, weeklyMinutes: weekly });
    } catch (e) {
      // A saved rate the engine no longer accepts is shown as no rate, never a guess.
      if (!isEngineError(e)) throw e;
    }
  }
  return {
    period,
    shopRateCents,
    closedJobs,
    quotes,
    workBooked,
    followUps: await followUpsFor(tx, shop.id),
    shopRateCheck,
    weeks: { pace: PACE_WEEKS, rateCheck: RATE_CHECK_WEEKS },
  };
}
