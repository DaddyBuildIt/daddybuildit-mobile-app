import "server-only";
import type { Db } from "@benchbook/db";
import {
  computeCloseout,
  computeJobCheck,
  isEngineError,
  rawEstimate,
  sumCents,
  type JobCheckResult,
  type OverReason,
  type StageMinutes,
} from "@benchbook/engine";
import { readSnapshot, type CloseoutView, type JobNumbers } from "@/lib/closeout";
import { getShopRate } from "@/server/shop-rate";

/**
 * How a job stands against its approved quote: the ONE place the numbers for
 * "how the job is going", the close-out review and the close-out itself are
 * made, so the three always agree. Every number comes from the engine
 * (`computeCloseout`, `computeJobCheck`, `sumCents`); nothing here adds,
 * multiplies or rounds money.
 */

/** What the job's quote version stored: only the parts read here. */
export interface StoredResult {
  labourByStage?: { stage: unknown; minutes: unknown }[];
  materialsSubtotalCents?: unknown;
  extrasSubtotalCents?: unknown;
}

/** The shop's overhead and wanted pay an hour, or null when there is no shop rate yet. */
export type RatePair = { overheadPerHourCents: number; payPerHourCents: number } | null;

export async function currentRatePair(tx: Db, shopId: string): Promise<RatePair> {
  const rate = await getShopRate(tx, shopId);
  const b = rate?.breakdown;
  return b
    ? { overheadPerHourCents: b.overheadPerHourCents, payPerHourCents: b.payPerHourCents }
    : null;
}

/** The quote's minutes by stage, from its stored result (the engine's `labourByStage`). */
export function quotedStageMinutes(result: StoredResult): StageMinutes {
  const out: StageMinutes = {};
  for (const row of result.labourByStage ?? []) {
    if (typeof row?.stage === "string" && typeof row.minutes === "number") {
      out[row.stage] = row.minutes;
    }
  }
  return out;
}

/**
 * The maker's own estimate by stage on a quote version, before any lesson from past jobs
 * (the engine's `rawEstimate` over the stored engine input). Exact for versions that kept
 * what the maker typed (`rawMinutes`); worked back from the quoted minutes and
 * `lessonsApplied` for older ones. Null when the stored input cannot be read.
 */
export function estimateOf(engineInput: unknown): StageMinutes | null {
  const input = engineInput as {
    labour?: unknown;
    lessonsApplied?: unknown;
    rawMinutes?: unknown;
  } | null;
  if (!input || typeof input !== "object" || !Array.isArray(input.labour)) return null;
  try {
    return rawEstimate({
      labour: input.labour as { id: string; stage: string; minutes: number }[],
      lessonsApplied: (input.lessonsApplied ?? null) as Record<string, number> | null,
      rawMinutes: (input.rawMinutes ?? null) as Record<string, number> | null,
    }).minutesByStage;
  } catch (e) {
    if (isEngineError(e)) return null;
    throw e;
  }
}

const whole = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

export interface WorkInput {
  priceCents: number;
  /** The approved version's stored result. */
  result: StoredResult;
  /** Whole minutes logged, by stage, not counting replaced entries. */
  loggedMinutes: StageMinutes;
  materialsSpent: readonly number[];
  extrasSpent: readonly number[];
  rate: RatePair;
}

/** Quoted against actual, worked by the engine. The same call for the screen and the close-out. */
export function workNumbers(input: WorkInput): JobNumbers {
  const actualMaterialsCents = sumCents([...input.materialsSpent]);
  const actualExtrasCents = sumCents([...input.extrasSpent]);
  const quotedMaterialsCents = whole(input.result.materialsSubtotalCents);
  const quotedExtrasCents = whole(input.result.extrasSubtotalCents);
  const closeout = computeCloseout({
    priceCents: input.priceCents,
    quotedMinutesByStage: quotedStageMinutes(input.result),
    quotedMaterialsCents,
    quotedExtrasCents,
    actualMinutesByStage: input.loggedMinutes,
    actualMaterialsCents,
    actualExtrasCents,
  });

  // The job check needs time worked: with none, there is no hourly number to give.
  let check: JobCheckResult | null = null;
  if (closeout.totalActualMinutes > 0) {
    try {
      check = computeJobCheck({
        priceCents: input.priceCents,
        materialsCents: actualMaterialsCents,
        otherCostsCents: actualExtrasCents,
        cardFeePercent: 0,
        minutes: closeout.totalActualMinutes,
        shopRate: input.rate,
      });
    } catch (e) {
      if (!isEngineError(e)) throw e;
    }
  }
  return {
    priceCents: input.priceCents,
    closeout,
    quotedMaterialsCents,
    quotedExtrasCents,
    actualMaterialsCents,
    actualExtrasCents,
    actualCostCents: sumCents([actualMaterialsCents, actualExtrasCents]),
    check,
  };
}

/** The numbers for a job straight from the database, inside the caller's transaction. */
export async function loadWorkNumbers(
  tx: Db,
  shopId: string,
  jobId: string,
  quoteVersionId: string,
): Promise<JobNumbers> {
  const v = await tx.query<{ price_cents: number; engine_result: StoredResult }>(
    "select price_cents, engine_result from app.quote_versions where id = $1 and org_id = $2",
    [quoteVersionId, shopId],
  );
  const version = v.rows[0]!;
  const entries = await tx.query<{ stage: string; minutes: number }>(
    `select stage, minutes from app.time_entries
      where org_id = $1 and job_id = $2 and replaced_by_id is null
      order by created_at, id`,
    [shopId, jobId],
  );
  const logged: StageMinutes = {};
  for (const e of entries.rows) logged[e.stage] = (logged[e.stage] ?? 0) + e.minutes;
  const spent = await tx.query<{ kind: "material" | "extra"; amount_cents: number }>(
    "select kind, amount_cents from app.expenses where org_id = $1 and job_id = $2",
    [shopId, jobId],
  );
  return workNumbers({
    priceCents: version.price_cents,
    result: version.engine_result,
    loggedMinutes: logged,
    materialsSpent: spent.rows.filter((e) => e.kind === "material").map((e) => e.amount_cents),
    extrasSpent: spent.rows.filter((e) => e.kind === "extra").map((e) => e.amount_cents),
    rate: await currentRatePair(tx, shopId),
  });
}

/** A job's close-out as the API sends it, or null when the job has none. */
export async function readCloseout(
  tx: Db,
  shopId: string,
  jobId: string,
): Promise<CloseoutView | null> {
  const r = await tx.query<{
    id: string;
    snapshot: unknown;
    price_cents: number;
    actual_cost_cents: number;
    profit_per_hour_cents: number;
    engine_version: string;
    closed_at: Date;
    over_reason: OverReason | null;
  }>(
    `select id, snapshot, price_cents, actual_cost_cents, profit_per_hour_cents, engine_version,
            closed_at, over_reason
       from app.closeouts where org_id = $1 and job_id = $2`,
    [shopId, jobId],
  );
  const row = r.rows[0];
  if (!row) return null;
  const snapshot = readSnapshot(row.snapshot);
  return {
    id: row.id,
    closedAt: row.closed_at.toISOString(),
    engineVersion: row.engine_version,
    priceCents: row.price_cents,
    actualCostCents: row.actual_cost_cents,
    // The column holds 0 when no time was logged; the snapshot keeps the truth (null).
    profitPerHourCents: snapshot ? snapshot.closeout.profitPerHourCents : row.profit_per_hour_cents,
    snapshot,
    overReason: row.over_reason,
  };
}
