import "server-only";
import type { Db } from "@benchbook/db";
import {
  computeShopRate,
  isEngineError,
  type EngineError,
  type ShopRateInput,
} from "@benchbook/engine";
import { z } from "zod";
import { SHOP_RATE_LIMITS, type SavedShopRate } from "@/lib/shop-rate-form";
import { ApiError } from "./api";

const cents = (label: string, max: number, maxWords: string) =>
  z
    .number({ error: `${label} must be a number.` })
    .int({ error: `${label} must be whole cents.` })
    .min(0, { error: `${label} cannot be below zero.` })
    .max(max, { error: `${label} is more than ${maxWords}. Check the number.` });

const decimalPlaces = (n: number) => {
  const s = String(n);
  return s.includes("e") ? Infinity : (s.split(".")[1]?.length ?? 0);
};

const count = (label: string, max: number, places: number, unit: string) =>
  z
    .number({ error: `${label} must be a number.` })
    .min(0, { error: `${label} cannot be below zero.` })
    .max(max, { error: `${label} can be at most ${max} ${unit}.` })
    .refine((n) => decimalPlaces(n) <= places, {
      error: `${label} can have at most ${places} decimal places.`,
    });

/**
 * The shop rate inputs, exactly the engine's shape. The client never sends a
 * rate: any extra field (a `rateCents`, say) is dropped here, and the server
 * works the rate out itself.
 */
export const ShopRateBody = z.object({
  overheadLines: z
    .array(
      z.object({
        id: z
          .string({ error: "Each overhead line needs an id." })
          .trim()
          .min(1, { error: "Each overhead line needs an id." })
          .max(40, { error: "An overhead line id can be at most 40 characters." }),
        name: z
          .string({ error: "Each overhead line needs a name." })
          .trim()
          .min(1, { error: "Each overhead line needs a name." })
          .max(80, { error: "An overhead line name can be at most 80 characters." }),
        monthlyCents: cents(
          "Monthly overhead",
          SHOP_RATE_LIMITS.monthlyOverheadCents,
          "$1,000,000 a month",
        ),
      }),
      { error: "Send the overhead as a list of lines." },
    )
    .max(30, { error: "That is more than 30 overhead lines." }),
  payWantedYearCents: cents("Pay you want", SHOP_RATE_LIMITS.yearCents, "$10,000,000 a year"),
  helperWagesYearCents: cents(
    "Helper wages",
    SHOP_RATE_LIMITS.yearCents,
    "$10,000,000 a year",
  ).optional(),
  weeksPerYear: count("Weeks a year", SHOP_RATE_LIMITS.weeksPerYear, 3, "weeks"),
  hoursPerWeek: count("Hours a week", SHOP_RATE_LIMITS.hoursPerWeek, 3, "hours"),
  billablePercent: count(
    "Percent of hours you can bill",
    SHOP_RATE_LIMITS.billablePercent,
    2,
    "percent",
  ),
});

/** An engine refusal as a 400 with the plain message next to the right field. */
export function engineProblem(e: EngineError): ApiError {
  const field = (e.field ?? "billablePercent").replace(/\[(\d+)\]/g, ".$1");
  const message =
    e.code === "ZERO_BILLABLE_HOURS"
      ? e.message
      : e.code === "DUPLICATE_ID"
        ? "Two overhead lines have the same id. Give each its own."
        : "Something in these numbers is not allowed. Check them and try again.";
  return new ApiError(400, "invalid", message, { [field]: message });
}

/** Runs the engine, turning its refusals into plain 400s. */
export function workRate(input: ShopRateInput) {
  try {
    return computeShopRate(input);
  } catch (e) {
    if (isEngineError(e)) throw engineProblem(e);
    throw e;
  }
}

interface RateRow {
  version: number;
  inputs: ShopRateInput;
  rate_cents: number;
  engine_version: string;
  created_at: Date;
}

/** The shop's current rate, with the engine's working, or null when none is set yet. */
export async function getShopRate(tx: Db, shopId: string): Promise<SavedShopRate | null> {
  const r = await tx.query<RateRow>(
    `select version, inputs, rate_cents, engine_version, created_at
       from app.rate_settings where org_id = $1 and is_current
      order by version desc limit 1`,
    [shopId],
  );
  const row = r.rows[0];
  if (!row) return null;
  let breakdown: SavedShopRate["breakdown"] = null;
  let working: SavedShopRate["working"] = [];
  try {
    const { working: steps, rateCents: _rate, ...rest } = computeShopRate(row.inputs);
    void _rate;
    breakdown = rest;
    working = steps;
  } catch {
    // The saved rate is still shown; only its working is missing.
  }
  return {
    version: row.version,
    rateCents: row.rate_cents,
    inputs: row.inputs,
    engineVersion: row.engine_version,
    savedAt: row.created_at.toISOString(),
    breakdown,
    working,
  };
}
