import "server-only";
import type { Db } from "@benchbook/db";
import { readCookie } from "@/lib/session-cookie";
import type { PlanState, PlanSummary } from "@/lib/plan";
import { getConfig, type Config, type PlanSettings } from "./config";
import { testHooksEnabled } from "./test-hooks";

/**
 * The plan: the one place that works out which plan a shop is on.
 *
 * - `free`: fewer closed jobs than the free limit.
 * - `limit_reached`: the limit is reached and there is no live subscription.
 * - `subscribed`: there is a subscription row whose status counts as live.
 *
 * Closed jobs are counted from close-outs (`app.closeouts`), which the app can
 * only add to, so deleting or changing something cannot lower the count.
 * Whether the limit is enforced is a setting; with it off, nothing is ever
 * refused and the screen only shows where the shop stands.
 */

/**
 * Subscription statuses (Stripe's words) that count as paid up. `past_due`
 * counts: the card failed and Stripe is still retrying, and cutting a shop
 * off in the middle of that would punish an ordinary expired card. The others
 * do not count: canceled, unpaid, paused, incomplete and incomplete_expired
 * mean the shop is not paying now. See docs/DECISIONS.md.
 */
export const LIVE_STATUSES: readonly string[] = ["trialing", "active", "past_due"];

export const isLive = (status: string | null | undefined): boolean =>
  status != null && LIVE_STATUSES.includes(status);

/** The state from three plain facts. Pure, so tests can try every case. */
export function planStateFor(input: {
  closedJobs: number;
  freeLimit: number;
  subscriptionStatus: string | null;
}): PlanState {
  if (isLive(input.subscriptionStatus)) return "subscribed";
  return input.closedJobs >= input.freeLimit ? "limit_reached" : "free";
}

/**
 * The settings for one request. Normally the server's own. In the browser-test
 * setup only (test hooks on, in-process database), a `bb_test_plan` cookie of
 * the form `enforce.<limit>` turns enforcement on with that limit for that
 * browser alone, so one browser test can try the limit without moving every
 * other test's server.
 */
export function planSettings(
  config: Config = getConfig(),
  cookieHeader: string | null = null,
): PlanSettings {
  if (cookieHeader && config.testHooks && testHooksEnabled()) {
    const m = /^enforce\.(\d{1,3})$/.exec(readCookie(cookieHeader, "bb_test_plan") ?? "");
    if (m) return { ...config.plan, enforced: true, freeClosedJobs: Number(m[1]) };
  }
  return config.plan;
}

/** Where the shop stands. Reads only this shop's rows. */
export async function getPlan(
  tx: Db,
  shopId: string,
  settings: PlanSettings,
): Promise<PlanSummary> {
  const closed = await tx.query<{ n: string }>(
    "select count(*)::text as n from app.closeouts where org_id = $1",
    [shopId],
  );
  const sub = await tx.query<{ status: string }>(
    "select status from app.subscriptions where org_id = $1",
    [shopId],
  );
  const closedJobs = Number(closed.rows[0]?.n ?? 0);
  return {
    state: planStateFor({
      closedJobs,
      freeLimit: settings.freeClosedJobs,
      subscriptionStatus: sub.rows[0]?.status ?? null,
    }),
    closedJobs,
    freeLimit: settings.freeClosedJobs,
    priceCents: settings.priceCents,
    enforced: settings.enforced,
  };
}

/**
 * True when the limit is enforced and this shop is at `limit_reached`: the
 * API wrapper then refuses the route's action (see `plan` in api.ts).
 */
export async function isRefused(tx: Db, shopId: string, settings: PlanSettings): Promise<boolean> {
  if (!settings.enforced) return false;
  return (await getPlan(tx, shopId, settings)).state === "limit_reached";
}
