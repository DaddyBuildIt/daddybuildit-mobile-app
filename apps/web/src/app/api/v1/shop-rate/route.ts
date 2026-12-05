import { ENGINE_VERSION, type ShopRateInput } from "@benchbook/engine";
import { api } from "@/server/api";
import { recordEvent } from "@/server/events";
import { getShopRate, ShopRateBody, workRate } from "@/server/shop-rate";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/shop-rate
 *
 * { shopRate: null } when none is set yet, otherwise
 * { shopRate: { version, rateCents, inputs, engineVersion, savedAt (ISO),
 *               breakdown: { monthlyOverheadCents, yearlyOverheadCents, payWantedYearCents,
 *                            helperWagesYearCents, billableHoursPerYear, overheadPerHourCents,
 *                            helperWagesPerHourCents, payPerHourCents },
 *               working: [{ label, formula, value }] } }
 */
export const GET = api.get({
  auth: "shop",
  handler: async ({ shop, run }) => ({ shopRate: await run((tx) => getShopRate(tx, shop.id)) }),
});

/**
 * PUT /api/v1/shop-rate  { overheadLines, payWantedYearCents, helperWagesYearCents?,
 *                          weeksPerYear, hoursPerWeek, billablePercent }
 *
 * Saves a new version of the shop's rate and returns the same shape as GET.
 * The client never sends a rate: the server runs the engine itself.
 */
export const PUT = api.put({
  auth: "shop",
  body: ShopRateBody,
  idempotency: "optional",
  handler: async ({ body, shop, run }) => {
    const input: ShopRateInput = {
      overheadLines: body.overheadLines,
      payWantedYearCents: body.payWantedYearCents,
      helperWagesYearCents: body.helperWagesYearCents ?? 0,
      weeksPerYear: body.weeksPerYear,
      hoursPerWeek: body.hoursPerWeek,
      billablePercent: body.billablePercent,
    };
    const result = workRate(input);
    const shopRate = await run(async (tx) => {
      const saved = await tx.query<{ version: number }>(
        `insert into app.rate_settings (org_id, inputs, rate_cents, engine_version)
         values ($1, $2::jsonb, $3, $4) returning version`,
        [shop.id, JSON.stringify(input), result.rateCents, ENGINE_VERSION],
      );
      await recordEvent(tx, shop.id, "shop_rate_saved", {
        version: saved.rows[0]!.version,
        rate_cents: result.rateCents,
        engine_version: ENGINE_VERSION,
      });
      return getShopRate(tx, shop.id);
    });
    return { shopRate };
  },
});
