import { EngineError } from "./errors";
import {
  checkUniqueIds,
  formatRatio,
  formatScaled,
  QUANTITY_PLACES,
  readDecimal,
  readWhole,
  requireArray,
  requireId,
  requireObject,
  requirePlainObject,
  requireStage,
  roundDiv,
  scaledToNumber,
} from "./numbers";
import { readStageMinutes, type StageMinutes } from "./stages";
import type { LabourLine } from "./quote";
import { step, type Working } from "./working";

export interface ClosedJob {
  id: string;
  /** The kind of job, for example "dining table". Used only when options.kind is set. */
  kind?: string;
  quotedMinutesByStage: StageMinutes;
  actualMinutesByStage: StageMinutes;
  /**
   * The maker's own estimate by stage, before any lesson from past jobs was applied
   * (`rawEstimate`). When given, each ratio is actual / this estimate, and the quoted
   * minutes are not used. Left out: the quoted minutes are the estimate (engine 1.1.0).
   */
  rawMinutesByStage?: StageMinutes;
}

export interface SuggestOptions {
  /** Only use jobs of this kind. Left out: every job given is treated as the same kind. */
  kind?: string;
  /**
   * Jobs that must have quoted a stage and logged time on it before it gets a suggestion.
   * Whole number, at least 1. Default 3. Any bad option throws INVALID_OPTION.
   */
  minJobs?: number;
  /** Lowest multiplier offered. Up to 3 places. Default 0.5. */
  minMultiplier?: number;
  /** Highest multiplier offered. Up to 3 places. Default 3. */
  maxMultiplier?: number;
  /**
   * The multipliers in use now, by stage (a stage left out uses none, which is 1). Up to 3
   * places, more than 0, at most 1,000. Used only to say whether a suggestion is worth
   * offering (engine 1.1.0).
   */
  inUse?: Record<string, number>;
  /**
   * How close to the multiplier in use a suggestion must be to leave it alone, as a percent
   * of the one in use. 0 to 100, up to 2 places. Default 5 (engine 1.1.0).
   */
  closeEnoughPercent?: number;
}

export interface StageSuggestion {
  stage: string;
  /** The multiplier to offer: the median, held between the limits, 3 places, half up. */
  multiplier: number;
  /** The median of actual / estimate before the limits, 3 places, half up. */
  medianRatio: number;
  /** True when the median was outside the limits and was held to one of them. */
  clamped: boolean;
  /** Ids of the jobs behind it, in the order the jobs were given. */
  jobIds: string[];
  /**
   * Each job's actual / estimate for this stage (the estimate is rawMinutesByStage when
   * given, else the quoted minutes), 3 places, in the same order as jobIds.
   */
  ratios: number[];
  /** Jobs that quoted this stage but logged no time on it, so were left out, in the order given. */
  skippedJobIds: string[];
  /** The multiplier in use now for the stage (1 when none). 3 places (engine 1.1.0). */
  inUse: number;
  /**
   * False when the multiplier is within closeEnoughPercent of the one in use: the lesson in
   * use (or none) still fits, so there is nothing to offer (engine 1.1.0).
   */
  worthOffering: boolean;
}

export interface StageWithTooFewJobs {
  stage: string;
  /** The jobs that quoted this stage and logged time on it. */
  jobIds: string[];
  /** How many such jobs there are (fewer than minJobs). */
  jobCount: number;
  /** Jobs that quoted this stage but logged no time on it, so were left out, in the order given. */
  skippedJobIds: string[];
}

export interface SuggestResult {
  kind: string | null;
  minJobs: number;
  minMultiplier: number;
  maxMultiplier: number;
  closeEnoughPercent: number;
  /** Stages with enough jobs, in the order each stage first appears in the jobs. */
  suggestions: StageSuggestion[];
  /** Stages with fewer than minJobs jobs that quoted them and logged time. They get no suggestion. */
  tooFewJobs: StageWithTooFewJobs[];
  working: Working;
}

/** A multiplier for applyMultipliers: a map of stage to multiplier, or a list (for example result.suggestions). */
export type Multipliers = Record<string, number> | { stage: string; multiplier: number }[];

interface Ratio {
  n: bigint;
  d: bigint;
  jobId: string;
}

function cmp(a: { n: bigint; d: bigint }, b: { n: bigint; d: bigint }): number {
  const l = a.n * b.d;
  const r = b.n * a.d;
  return l < r ? -1 : l > r ? 1 : 0;
}

const P = QUANTITY_PLACES;
const MAX_MULTIPLIER = 1_000;

/** Reads an option, so that any bad option value throws INVALID_OPTION (same message and field). */
function asOption<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    if (e instanceof EngineError) throw new EngineError("INVALID_OPTION", e.message, e.field);
    throw e;
  }
}

export function suggestMultipliers(
  closedJobs: ClosedJob[],
  options: SuggestOptions = {},
): SuggestResult {
  const jobsRaw = requireArray(closedJobs, "closedJobs");
  const opts =
    options === undefined || options === null
      ? {}
      : asOption(() => requireObject(options, "options"));
  const kind =
    opts.kind === undefined || opts.kind === null
      ? null
      : typeof opts.kind === "string"
        ? opts.kind
        : (() => {
            throw new EngineError("INVALID_OPTION", "options.kind must be text.", "options.kind");
          })();
  const minJobs =
    opts.minJobs === undefined
      ? 3n
      : asOption(() => readWhole(opts.minJobs, "options.minJobs", 1_000_000));
  if (minJobs < 1n)
    throw new EngineError(
      "INVALID_OPTION",
      "options.minJobs must be at least 1.",
      "options.minJobs",
    );
  const minM =
    opts.minMultiplier === undefined
      ? 500n
      : asOption(() => readDecimal(opts.minMultiplier, "options.minMultiplier", P, MAX_MULTIPLIER));
  const maxM =
    opts.maxMultiplier === undefined
      ? 3000n
      : asOption(() => readDecimal(opts.maxMultiplier, "options.maxMultiplier", P, MAX_MULTIPLIER));
  if (minM > maxM) {
    throw new EngineError(
      "INVALID_OPTION",
      "options.minMultiplier cannot be above options.maxMultiplier.",
      "options.minMultiplier",
    );
  }
  const closeEnough =
    opts.closeEnoughPercent === undefined
      ? 500n
      : asOption(() => readDecimal(opts.closeEnoughPercent, "options.closeEnoughPercent", 2, 100));
  const inUse = new Map<string, bigint>();
  if (opts.inUse !== undefined) {
    const m = asOption(() => requirePlainObject(opts.inUse, "options.inUse"));
    for (const stage of Object.keys(m)) {
      const value = asOption(() =>
        readDecimal(m[stage], `options.inUse.${stage}`, P, MAX_MULTIPLIER),
      );
      if (value === 0n) {
        throw new EngineError(
          "INVALID_OPTION",
          `options.inUse.${stage} must be more than 0.`,
          `options.inUse.${stage}`,
        );
      }
      inUse.set(stage, value);
    }
  }

  const jobs = jobsRaw.map((raw, i) => {
    const f = `closedJobs[${i}]`;
    const j = requireObject(raw, f);
    if (j.kind !== undefined && j.kind !== null && typeof j.kind !== "string") {
      throw new EngineError("INVALID_INPUT", `${f}.kind must be text.`, `${f}.kind`);
    }
    return {
      id: requireId(j.id, `${f}.id`),
      kind: (j.kind ?? null) as string | null,
      quoted: readStageMinutes(j.quotedMinutesByStage, `${f}.quotedMinutesByStage`),
      actual: readStageMinutes(j.actualMinutesByStage, `${f}.actualMinutesByStage`),
      raw:
        j.rawMinutesByStage === undefined || j.rawMinutesByStage === null
          ? null
          : readStageMinutes(j.rawMinutesByStage, `${f}.rawMinutesByStage`),
    };
  });
  checkUniqueIds(
    jobs.map((j) => j.id),
    "closedJobs",
  );
  const used = kind === null ? jobs : jobs.filter((j) => j.kind === kind);
  const anyRaw = used.some((j) => j.raw !== null);

  // Every stage a job estimated (more than 0 minutes), in first-appearance order. The estimate
  // is the maker's own, before any lesson (rawMinutesByStage), when given; else the quoted
  // minutes. A job counts toward a stage only when it also logged time on it: no time logged
  // most likely means the time was not recorded, and a ratio of 0 would pull the suggestion
  // down. Those jobs are named.
  const byStage = new Map<string, { ratios: Ratio[]; skipped: string[] }>();
  for (const j of used) {
    for (const [stage, q] of j.raw ?? j.quoted) {
      if (q === 0n) continue;
      const entry = byStage.get(stage) ?? { ratios: [], skipped: [] };
      const a = j.actual.get(stage) ?? 0n;
      if (a === 0n) entry.skipped.push(j.id);
      else entry.ratios.push({ n: a, d: q, jobId: j.id });
      byStage.set(stage, entry);
    }
  }

  const working: Working = [];
  working.push(
    step(
      "Jobs used",
      kind === null ? "every closed job given" : `closed jobs of the kind "${kind}"`,
      `${used.length} ${used.length === 1 ? "job" : "jobs"}`,
    ),
  );
  const suggestions: StageSuggestion[] = [];
  const tooFewJobs: StageWithTooFewJobs[] = [];
  for (const [stage, { ratios, skipped }] of byStage) {
    const jobIds = ratios.map((r) => r.jobId);
    const skippedText = skipped.length
      ? `; left out because no time was logged: ${skipped.join(", ")}`
      : "";
    if (BigInt(ratios.length) < minJobs) {
      tooFewJobs.push({ stage, jobIds, jobCount: ratios.length, skippedJobIds: [...skipped] });
      working.push(
        step(
          `${stage} multiplier`,
          `only ${ratios.length} of the ${minJobs} jobs needed have this stage (${jobIds.join(", ") || "none"})${skippedText}`,
          "no suggestion yet",
        ),
      );
      continue;
    }
    const sorted = [...ratios].sort(cmp);
    const mid = Math.floor(sorted.length / 2);
    let median: { n: bigint; d: bigint };
    const hi = sorted[mid] as Ratio;
    if (sorted.length % 2 === 1) {
      median = { n: hi.n, d: hi.d };
    } else {
      const lo = sorted[mid - 1] as Ratio;
      median = { n: lo.n * hi.d + hi.n * lo.d, d: 2n * lo.d * hi.d };
    }
    const medianRounded = roundDiv(median.n * 1000n, median.d);
    let mult = medianRounded;
    let clamped: "lowest" | "highest" | null = null;
    if (median.n * 1000n < minM * median.d) {
      mult = minM;
      clamped = "lowest";
    } else if (median.n * 1000n > maxM * median.d) {
      mult = maxM;
      clamped = "highest";
    }
    const ratioTexts = sorted.map((r) => formatRatio(r.n, r.d, 3));
    const middle =
      sorted.length % 2 === 1 ? "the middle one" : "halfway between the two middle ones";
    const current = inUse.get(stage) ?? 1000n;
    // Close enough: |suggested - in use| <= in use x percent / 100 (thousandths and hundredths).
    const gap = mult > current ? mult - current : current - mult;
    const worthOffering = gap * 10_000n > current * closeEnough;
    working.push(
      step(
        `${stage} multiplier`,
        `actual / ${anyRaw ? "estimated (before any lesson)" : "quoted"} minutes on ${ratios.length} jobs (${jobIds.join(", ")}), smallest to largest: ${ratioTexts.join(", ")}; ${middle}` +
          (clamped
            ? ` is ${formatScaled(medianRounded, 3)}, held to the ${clamped} allowed, ${formatScaled(mult, 3)}`
            : "") +
          skippedText +
          (opts.inUse === undefined
            ? ""
            : `; in use now x ${formatScaled(current, 3)}, ` +
              (worthOffering
                ? `more than ${formatScaled(closeEnough, 2)}% away, so it is offered`
                : `within ${formatScaled(closeEnough, 2)}%, so nothing is offered`)),
        `x ${formatScaled(mult, 3)}`,
      ),
    );
    suggestions.push({
      stage,
      multiplier: scaledToNumber(mult, 3, "multiplier"),
      medianRatio: scaledToNumber(medianRounded, 3, "multiplier"),
      clamped: clamped !== null,
      jobIds,
      ratios: ratios.map((r) => scaledToNumber(roundDiv(r.n * 1000n, r.d), 3, "ratio")),
      skippedJobIds: [...skipped],
      inUse: scaledToNumber(current, 3, "multiplier"),
      worthOffering,
    });
  }

  return {
    kind,
    minJobs: Number(minJobs),
    minMultiplier: scaledToNumber(minM, 3, "multiplier"),
    maxMultiplier: scaledToNumber(maxM, 3, "multiplier"),
    closeEnoughPercent: scaledToNumber(closeEnough, 2, "percent"),
    suggestions,
    tooFewJobs,
    working,
  };
}

/**
 * New labour lines with each line's minutes x its stage's multiplier, rounded half up to
 * whole minutes. A stage with no multiplier, or a multiplier of exactly 1, keeps its line
 * exactly as it was. Never changes a price by itself: compute the quote again with the new lines.
 */
export function applyMultipliers<L extends LabourLine>(
  labourLines: L[],
  multipliers: Multipliers,
): L[] {
  const lines = requireArray(labourLines, "labourLines");
  const mults = new Map<string, bigint>();
  if (Array.isArray(multipliers)) {
    requireArray(multipliers, "multipliers").forEach((raw, i) => {
      const f = `multipliers[${i}]`;
      const m = requireObject(raw, f);
      const stage = requireStage(m.stage, `${f}.stage`);
      if (mults.has(stage)) {
        throw new EngineError(
          "DUPLICATE_ID",
          `Two multipliers are for the stage "${stage}".`,
          `${f}.stage`,
        );
      }
      mults.set(stage, readDecimal(m.multiplier, `${f}.multiplier`, P, MAX_MULTIPLIER));
    });
  } else {
    const m = requirePlainObject(multipliers, "multipliers");
    for (const stage of Object.keys(m)) {
      requireStage(stage, "multipliers");
      mults.set(stage, readDecimal(m[stage], `multipliers.${stage}`, P, MAX_MULTIPLIER));
    }
  }
  const out = lines.map((raw, i) => {
    const f = `labourLines[${i}]`;
    const l = requireObject(raw, f);
    requireId(l.id, `${f}.id`);
    const stage = requireStage(l.stage, `${f}.stage`);
    const minutes = readDecimal(l.minutes, `${f}.minutes`, P, 10_000_000);
    const mult = mults.get(stage);
    if (mult === undefined || mult === 1000n) return { ...(raw as L) };
    // minutes and multiplier are both thousandths: product is at scale 10^6.
    const scaled = roundDiv(minutes * mult, 1_000_000n);
    return { ...(raw as L), minutes: scaledToNumber(scaled, 0, "minutes") };
  });
  checkUniqueIds(
    out.map((l) => l.id),
    "labourLines",
  );
  return out;
}
