import { EngineError } from "./errors";
import {
  readCents,
  requireArray,
  requireObject,
  requireString,
  roundDiv,
  scaledToNumber,
  toSafe,
} from "./numbers";
import { readStageMinutes } from "./stages";

/**
 * Shop numbers, part 1: what the shop's closed jobs say. Pure functions over the
 * figures the server reads from the stored close-outs. The money and time math is
 * the same as `computeCloseout`: "what an hour paid" is
 * (price - materials - extras) x 60,000 / minutes in thousandths, rounded half
 * away from zero, so one job here agrees with its close-out to the cent.
 * Totals over several jobs are sums first, then one division (never an average
 * of averages). Time zones stay out: the caller hands over month keys.
 */

export interface ClosedJobFigures {
  /** The price charged, whole cents. */
  priceCents: number;
  quotedMinutesByStage: Record<string, number>;
  actualMinutesByStage: Record<string, number>;
  quotedMaterialsCents: number;
  quotedExtrasCents: number;
  actualMaterialsCents: number;
  actualExtrasCents: number;
  /** The kind of work, or null for a job with none. */
  kindId: string | null;
  kindName: string | null;
  /** The month the job was closed in the shop's time zone, as "2026-11". */
  month: string;
}

export interface ClosedJobsInput {
  jobs: ClosedJobFigures[];
  /** The shop's current hourly rate, whole cents, or null when none is set. */
  shopRateCents: number | null;
}

/** The same figures for any group of closed jobs. */
export interface ClosedGroup {
  /** Every closed job in the group. */
  jobs: number;
  /** Jobs with time logged. Only these count toward hours and "what an hour paid". */
  jobsWithTime: number;
  /** Price of every job in the group. */
  totalPriceCents: number;
  /** Materials and extras spent on every job in the group. */
  totalCostCents: number;
  /** Actual hours on the jobs with time logged, 2 places, as `computeCloseout` rounds them. */
  totalHours: number;
  /** (price - cost) of the jobs with time logged, per hour of their actual time. Null when none. */
  hourPaidCents: number | null;
  /** Actual minutes against quoted minutes on the jobs with time logged: percent over (below 0 is under), whole percent. Null when nothing was quoted. */
  hoursVsQuotedPercent: number | null;
}

export type VersusRate = "above" | "below" | "same";

export interface KindFigures extends ClosedGroup {
  kindId: string | null;
  kindName: string | null;
  /** Against the shop rate. Null when no rate is set or no hour figure exists. */
  versusShopRate: VersusRate | null;
}

export interface StageFigures {
  stage: string;
  /** Jobs with time logged that quoted or logged this stage. */
  jobs: number;
  quotedMinutes: number;
  actualMinutes: number;
  /** actual - quoted. Below zero when the stage ran under. */
  differenceMinutes: number;
  /** Percent over (below 0 is under), whole percent. Null when the stage was not quoted. */
  percentOver: number | null;
}

export interface MonthFigures extends ClosedGroup {
  month: string;
}

export interface ClosedJobsResult extends ClosedGroup {
  /** Actual materials minus quoted materials, over every job. */
  materialsGapCents: number;
  /** Actual extras minus quoted extras, over every job. */
  extrasGapCents: number;
  /** Highest hour figure first, kinds with no hour figure last. */
  byKind: KindFigures[];
  /** In the order stages first appear. */
  byStage: StageFigures[];
  /** The stage that lost the most minutes. Null when no stage ran over. */
  worstStage: StageFigures | null;
  /** Oldest month first. */
  byMonth: MonthFigures[];
}

interface Job {
  price: bigint;
  cost: bigint;
  qMat: bigint;
  qExt: bigint;
  aMat: bigint;
  aExt: bigint;
  quoted: Map<string, bigint>;
  actual: Map<string, bigint>;
  totalQ: bigint;
  totalA: bigint;
  kindId: string | null;
  kindName: string | null;
  month: string;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const sum = (m: Map<string, bigint>): bigint => [...m.values()].reduce((a, b) => a + b, 0n);

function readJob(raw: unknown, i: number): Job {
  const f = `jobs[${i}]`;
  const o = requireObject(raw, f);
  const quoted = readStageMinutes(o.quotedMinutesByStage, `${f}.quotedMinutesByStage`);
  const actual = readStageMinutes(o.actualMinutesByStage, `${f}.actualMinutesByStage`);
  const aMat = readCents(o.actualMaterialsCents, `${f}.actualMaterialsCents`);
  const aExt = readCents(o.actualExtrasCents, `${f}.actualExtrasCents`);
  const month = requireString(o.month, `${f}.month`);
  if (!MONTH.test(month)) {
    throw new EngineError("INVALID_INPUT", `${f}.month must look like 2026-11.`, `${f}.month`);
  }
  const kindId = o.kindId === null || o.kindId === undefined ? null : requireString(o.kindId, f);
  const kindName =
    o.kindName === null || o.kindName === undefined ? null : requireString(o.kindName, f);
  return {
    price: readCents(o.priceCents, `${f}.priceCents`),
    cost: aMat + aExt,
    qMat: readCents(o.quotedMaterialsCents, `${f}.quotedMaterialsCents`),
    qExt: readCents(o.quotedExtrasCents, `${f}.quotedExtrasCents`),
    aMat,
    aExt,
    quoted,
    actual,
    totalQ: sum(quoted),
    totalA: sum(actual),
    kindId,
    kindName,
    month,
  };
}

/** Whole percent, half away from zero, of (actual - quoted) / quoted. Null when quoted is 0. */
function percentOver(actual: bigint, quoted: bigint): number | null {
  if (quoted === 0n) return null;
  return toSafe(roundDiv((actual - quoted) * 100n, quoted), "percent");
}

/** minutes are thousandths. */
const minutesOut = (m: bigint): number => scaledToNumber(m, 3, "minutes");

function group(jobs: Job[]): ClosedGroup {
  const timed = jobs.filter((j) => j.totalA > 0n);
  let price = 0n;
  let cost = 0n;
  for (const j of jobs) {
    price += j.price;
    cost += j.cost;
  }
  let tPrice = 0n;
  let tCost = 0n;
  let tA = 0n;
  let tQ = 0n;
  for (const j of timed) {
    tPrice += j.price;
    tCost += j.cost;
    tA += j.totalA;
    tQ += j.totalQ;
  }
  return {
    jobs: jobs.length,
    jobsWithTime: timed.length,
    totalPriceCents: toSafe(price, "total price"),
    totalCostCents: toSafe(cost, "total cost"),
    totalHours: scaledToNumber(roundDiv(tA, 600n), 2, "hours"),
    hourPaidCents:
      tA === 0n ? null : toSafe(roundDiv((tPrice - tCost) * 60_000n, tA), "what an hour paid"),
    hoursVsQuotedPercent: percentOver(tA, tQ),
  };
}

export function versus(hourPaid: number | null, rate: number | null): VersusRate | null {
  if (hourPaid === null || rate === null) return null;
  return hourPaid > rate ? "above" : hourPaid < rate ? "below" : "same";
}

export function computeClosedJobInsights(input: ClosedJobsInput): ClosedJobsResult {
  const o = requireObject(input, "input");
  const jobs = requireArray(o.jobs, "jobs").map(readJob);
  const rate =
    o.shopRateCents === null || o.shopRateCents === undefined
      ? null
      : toSafe(readCents(o.shopRateCents, "shopRateCents"), "shop rate");

  let qMat = 0n;
  let qExt = 0n;
  let aMat = 0n;
  let aExt = 0n;
  for (const j of jobs) {
    qMat += j.qMat;
    qExt += j.qExt;
    aMat += j.aMat;
    aExt += j.aExt;
  }

  // Kinds, in the order they first appear; a job with no kind of work is its own group.
  const kinds = new Map<string, Job[]>();
  for (const j of jobs) {
    const key = j.kindId ?? "";
    kinds.set(key, [...(kinds.get(key) ?? []), j]);
  }
  const byKind: KindFigures[] = [...kinds.values()].map((list) => ({
    kindId: list[0]!.kindId,
    kindName: list[0]!.kindName,
    ...group(list),
    versusShopRate: versus(group(list).hourPaidCents, rate),
  }));
  byKind.sort((a, b) => {
    if (a.hourPaidCents === null || b.hourPaidCents === null) {
      if (a.hourPaidCents === b.hourPaidCents)
        return (a.kindName ?? "").localeCompare(b.kindName ?? "");
      return a.hourPaidCents === null ? 1 : -1;
    }
    return b.hourPaidCents - a.hourPaidCents || (a.kindName ?? "").localeCompare(b.kindName ?? "");
  });

  // Stages: only jobs with time logged, so a job nobody logged time on does not read as "under".
  const stageOrder: string[] = [];
  const stageRows = new Map<string, { jobs: number; q: bigint; a: bigint }>();
  for (const j of jobs.filter((x) => x.totalA > 0n)) {
    const names = [...j.quoted.keys()];
    for (const k of j.actual.keys()) if (!j.quoted.has(k)) names.push(k);
    for (const name of names) {
      let row = stageRows.get(name);
      if (!row) {
        row = { jobs: 0, q: 0n, a: 0n };
        stageRows.set(name, row);
        stageOrder.push(name);
      }
      row.jobs += 1;
      row.q += j.quoted.get(name) ?? 0n;
      row.a += j.actual.get(name) ?? 0n;
    }
  }
  const byStage: StageFigures[] = stageOrder.map((stage) => {
    const r = stageRows.get(stage)!;
    return {
      stage,
      jobs: r.jobs,
      quotedMinutes: minutesOut(r.q),
      actualMinutes: minutesOut(r.a),
      differenceMinutes: minutesOut(r.a - r.q),
      percentOver: percentOver(r.a, r.q),
    };
  });
  let worstStage: StageFigures | null = null;
  for (const s of byStage) {
    if (s.differenceMinutes <= 0) continue;
    if (!worstStage || s.differenceMinutes > worstStage.differenceMinutes) worstStage = s;
  }

  const months = new Map<string, Job[]>();
  for (const j of jobs) months.set(j.month, [...(months.get(j.month) ?? []), j]);
  const byMonth: MonthFigures[] = [...months.keys()]
    .sort()
    .map((month) => ({ month, ...group(months.get(month)!) }));

  return {
    ...group(jobs),
    materialsGapCents: toSafe(aMat - qMat, "materials gap"),
    extrasGapCents: toSafe(aExt - qExt, "extras gap"),
    byKind,
    byStage,
    worstStage,
    byMonth,
  };
}
