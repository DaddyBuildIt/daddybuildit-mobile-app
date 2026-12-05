import {
  centsText,
  formatRatio,
  formatScaled,
  readCents,
  requireObject,
  roundDiv,
  scaledToNumber,
  toSafe,
} from "./numbers";
import { readStageMinutes, type StageMinutes } from "./stages";
import { step, type Working } from "./working";

export interface CloseoutInput {
  /** The price charged, whole cents. */
  priceCents: number;
  quotedMinutesByStage: StageMinutes;
  quotedMaterialsCents: number;
  quotedExtrasCents: number;
  actualMinutesByStage: StageMinutes;
  actualMaterialsCents: number;
  actualExtrasCents: number;
}

export interface StageGap {
  stage: string;
  quotedMinutes: number;
  actualMinutes: number;
  /** actual - quoted. Below zero when the stage ran under. */
  differenceMinutes: number;
  /** actual / quoted, 3 places, half up. Null when the stage was not quoted (0 minutes). */
  ratio: number | null;
}

export interface CloseoutResult {
  /** Quoted stages in their order, then stages that were only in the actual minutes. */
  stages: StageGap[];
  totalQuotedMinutes: number;
  totalActualMinutes: number;
  differenceMinutes: number;
  /** Minutes / 60, each rounded half away from zero to 2 places. */
  quotedHours: number;
  actualHours: number;
  differenceHours: number;
  /** actual materials - quoted materials. */
  materialsGapCents: number;
  /** actual extras - quoted extras. */
  extrasGapCents: number;
  /** (price - actual materials - actual extras) / actual hours, half away from zero. Null with no actual time. */
  profitPerHourCents: number | null;
  /** The same with the quoted numbers, for comparison. Null with no quoted time. */
  quotedProfitPerHourCents: number | null;
  working: Working;
}

function hoursText(minutes: bigint): string {
  return formatRatio(minutes, 60_000n, 2) + " hours";
}

/** Time to divide by: hours when they are exact to 2 places, otherwise "(1,688 minutes / 60)". */
function exactHoursText(minutes: bigint): string {
  return minutes % 600n === 0n ? hoursText(minutes) : `(${formatScaled(minutes, 3)} minutes / 60)`;
}

function signedMinutes(m: bigint): string {
  return (m > 0n ? "+" : "") + formatScaled(m, 3) + " minutes";
}

function signedCents(c: bigint): string {
  return (c > 0n ? "+" : "") + centsText(c);
}

export function computeCloseout(input: CloseoutInput): CloseoutResult {
  const o = requireObject(input, "input");
  const price = readCents(o.priceCents, "priceCents");
  const quoted = readStageMinutes(o.quotedMinutesByStage, "quotedMinutesByStage");
  const actual = readStageMinutes(o.actualMinutesByStage, "actualMinutesByStage");
  const qMat = readCents(o.quotedMaterialsCents, "quotedMaterialsCents");
  const qExt = readCents(o.quotedExtrasCents, "quotedExtrasCents");
  const aMat = readCents(o.actualMaterialsCents, "actualMaterialsCents");
  const aExt = readCents(o.actualExtrasCents, "actualExtrasCents");

  const keys = [...quoted.keys()];
  for (const k of actual.keys()) if (!quoted.has(k)) keys.push(k);

  const working: Working = [];
  let totalQ = 0n;
  let totalA = 0n;
  const stages: StageGap[] = keys.map((stage) => {
    const q = quoted.get(stage) ?? 0n;
    const a = actual.get(stage) ?? 0n;
    totalQ += q;
    totalA += a;
    const ratio = q === 0n ? null : scaledToNumber(roundDiv(a * 1000n, q), 3, "ratio");
    const ratioWords = q === 0n ? "not quoted" : `${formatRatio(a, q, 3)} times the quote`;
    working.push(
      step(
        `${stage} time`,
        `${formatScaled(a, 3)} actual - ${formatScaled(q, 3)} quoted minutes`,
        `${signedMinutes(a - q)} (${ratioWords})`,
      ),
    );
    return {
      stage,
      quotedMinutes: scaledToNumber(q, 3, "minutes"),
      actualMinutes: scaledToNumber(a, 3, "minutes"),
      differenceMinutes: scaledToNumber(a - q, 3, "minutes"),
      ratio,
    };
  });
  const diff = totalA - totalQ;
  working.push(
    step(
      "Total time",
      `${formatScaled(totalA, 3)} actual - ${formatScaled(totalQ, 3)} quoted minutes`,
      `${signedMinutes(diff)}, ${hoursText(diff)}`,
    ),
  );
  working.push(
    step(
      "Materials",
      `${centsText(aMat)} actual - ${centsText(qMat)} quoted`,
      signedCents(aMat - qMat),
    ),
  );
  working.push(
    step(
      "Extras",
      `${centsText(aExt)} actual - ${centsText(qExt)} quoted`,
      signedCents(aExt - qExt),
    ),
  );

  // Profit per hour = (price - materials - extras) / (minutes / 60) = (...) x 60,000 / minutes in thousandths.
  const perHour = (minutes: bigint, mat: bigint, ext: bigint): bigint | null =>
    minutes === 0n ? null : roundDiv((price - mat - ext) * 60_000n, minutes);
  const aPer = perHour(totalA, aMat, aExt);
  const qPer = perHour(totalQ, qMat, qExt);
  working.push(
    step(
      "Profit per hour, actual",
      `(${centsText(price)} price - ${centsText(aMat)} materials - ${centsText(aExt)} extras) / ${exactHoursText(totalA)}`,
      aPer === null ? "none, no time was logged" : `${centsText(aPer)} an hour`,
    ),
  );
  working.push(
    step(
      "Profit per hour, as quoted",
      `(${centsText(price)} price - ${centsText(qMat)} materials - ${centsText(qExt)} extras) / ${exactHoursText(totalQ)}`,
      qPer === null ? "none, no time was quoted" : `${centsText(qPer)} an hour`,
    ),
  );

  const hours = (m: bigint): number => scaledToNumber(roundDiv(m, 600n), 2, "hours");
  return {
    stages,
    totalQuotedMinutes: scaledToNumber(totalQ, 3, "minutes"),
    totalActualMinutes: scaledToNumber(totalA, 3, "minutes"),
    differenceMinutes: scaledToNumber(diff, 3, "minutes"),
    quotedHours: hours(totalQ),
    actualHours: hours(totalA),
    differenceHours: hours(diff),
    materialsGapCents: toSafe(aMat - qMat, "materials gap"),
    extrasGapCents: toSafe(aExt - qExt, "extras gap"),
    profitPerHourCents: aPer === null ? null : toSafe(aPer, "profit per hour"),
    quotedProfitPerHourCents: qPer === null ? null : toSafe(qPer, "profit per hour"),
    working,
  };
}
