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
}

export interface SuggestOptions {
  /** Only use jobs of this kind. Left out: every job given is treated as the same kind. */
  kind?: string;
  /** Jobs that must have quoted a stage before it gets a suggestion. Whole number, at least 1. Default 3. */
  minJobs?: number;
  /** Lowest multiplier offered. Up to 3 places. Default 0.5. */
  minMultiplier?: number;
  /** Highest multiplier offered. Up to 3 places. Default 3. */
  maxMultiplier?: number;
}

export interface StageSuggestion {
  stage: string;
  /** The multiplier to offer: the median, held between the limits, 3 places, half up. */
  multiplier: number;
  /** The median of actual / quoted before the limits, 3 places, half up. */
  medianRatio: number;
  /** True when the median was outside the limits and was held to one of them. */
  clamped: boolean;
  /** Ids of the jobs behind it, in the order the jobs were given. */
  jobIds: string[];
  /** Each job's actual / quoted for this stage, 3 places, in the same order as jobIds. */
  ratios: number[];
}

export interface StageWithTooFewJobs {
  stage: string;
  jobIds: string[];
  /** How many jobs quoted this stage (fewer than minJobs). */
  jobCount: number;
}

export interface SuggestResult {
  kind: string | null;
  minJobs: number;
  minMultiplier: number;
  maxMultiplier: number;
  /** Stages with enough jobs, in the order each stage first appears in the jobs. */
  suggestions: StageSuggestion[];
  /** Stages quoted by fewer than minJobs jobs. They get no suggestion. */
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

export function suggestMultipliers(
  closedJobs: ClosedJob[],
  options: SuggestOptions = {},
): SuggestResult {
  const jobsRaw = requireArray(closedJobs, "closedJobs");
  const opts = options === undefined || options === null ? {} : requireObject(options, "options");
  const kind =
    opts.kind === undefined || opts.kind === null
      ? null
      : typeof opts.kind === "string"
        ? opts.kind
        : (() => {
            throw new EngineError("INVALID_OPTION", "options.kind must be text.", "options.kind");
          })();
  const minJobs =
    opts.minJobs === undefined ? 3n : readWhole(opts.minJobs, "options.minJobs", 1_000_000);
  if (minJobs < 1n)
    throw new EngineError(
      "INVALID_OPTION",
      "options.minJobs must be at least 1.",
      "options.minJobs",
    );
  const minM =
    opts.minMultiplier === undefined
      ? 500n
      : readDecimal(opts.minMultiplier, "options.minMultiplier", P, MAX_MULTIPLIER);
  const maxM =
    opts.maxMultiplier === undefined
      ? 3000n
      : readDecimal(opts.maxMultiplier, "options.maxMultiplier", P, MAX_MULTIPLIER);
  if (minM > maxM) {
    throw new EngineError(
      "INVALID_OPTION",
      "options.minMultiplier cannot be above options.maxMultiplier.",
      "options.minMultiplier",
    );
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
    };
  });
  checkUniqueIds(
    jobs.map((j) => j.id),
    "closedJobs",
  );
  const used = kind === null ? jobs : jobs.filter((j) => j.kind === kind);

  // Every stage a job quoted (more than 0 minutes), in first-appearance order.
  const byStage = new Map<string, Ratio[]>();
  for (const j of used) {
    for (const [stage, q] of j.quoted) {
      if (q === 0n) continue;
      const list = byStage.get(stage) ?? [];
      list.push({ n: j.actual.get(stage) ?? 0n, d: q, jobId: j.id });
      byStage.set(stage, list);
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
  for (const [stage, ratios] of byStage) {
    const jobIds = ratios.map((r) => r.jobId);
    if (BigInt(ratios.length) < minJobs) {
      tooFewJobs.push({ stage, jobIds, jobCount: ratios.length });
      working.push(
        step(
          `${stage} multiplier`,
          `only ${ratios.length} of the ${minJobs} jobs needed have this stage (${jobIds.join(", ")})`,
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
    working.push(
      step(
        `${stage} multiplier`,
        `actual / quoted minutes on ${ratios.length} jobs (${jobIds.join(", ")}), smallest to largest: ${ratioTexts.join(", ")}; ${middle}` +
          (clamped
            ? ` is ${formatScaled(medianRounded, 3)}, held to the ${clamped} allowed, ${formatScaled(mult, 3)}`
            : ""),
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
    });
  }

  return {
    kind,
    minJobs: Number(minJobs),
    minMultiplier: scaledToNumber(minM, 3, "multiplier"),
    maxMultiplier: scaledToNumber(maxM, 3, "multiplier"),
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
