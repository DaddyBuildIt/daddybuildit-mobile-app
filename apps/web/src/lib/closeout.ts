import {
  formatCents,
  stageUse,
  type CloseoutResult,
  type JobCheckResult,
  type OverReason,
  type StageMinutes,
} from "@benchbook/engine";
import { formatMinutes } from "./quotes";

/**
 * Close-out and suggestions: the shapes the API sends and the plain wording
 * shared by the screens and the server. No money math here: every number comes
 * from `@benchbook/engine` (or from the snapshot it was stored in). The words
 * only compare two numbers the engine already gave, or name them.
 */

/** The numbers behind "how the job is going" and the close-out review. All from the engine. */
export interface JobNumbers {
  priceCents: number;
  /** `computeCloseout` over the quote and what has been logged and spent. */
  closeout: CloseoutResult;
  quotedMaterialsCents: number;
  quotedExtrasCents: number;
  actualMaterialsCents: number;
  actualExtrasCents: number;
  /** Materials and extras spent, added up by the engine. */
  actualCostCents: number;
  /**
   * `computeJobCheck` over the same numbers, with the shop's overhead and the pay it wants
   * when a shop rate is set. Null when no time is logged (the engine needs more than 0).
   */
  check: JobCheckResult | null;
}

/**
 * What is stored in `closeouts.snapshot`. Frozen: a closed job is read from this, never
 * recomputed. Version 2 (from engine 1.1.0) adds the maker's own estimate by stage; a
 * version 1 snapshot has none, and suggestions work it out from the job's frozen version.
 */
export interface CloseoutSnapshot extends JobNumbers {
  v: 1 | 2;
  /** The kind of work, as named when the job was closed. */
  kind: { id: string; name: string } | null;
  /**
   * The maker's own estimate by stage on the version the job closed on, before any lesson
   * from past jobs was applied (the engine's `rawEstimate`). Version 2 only.
   */
  rawMinutesByStage?: StageMinutes;
}

/** A close-out as the API sends it. `snapshot` is null only for a row written in some other form. */
export interface CloseoutView {
  id: string;
  closedAt: string;
  engineVersion: string;
  priceCents: number;
  /** Actual materials and extras spent. */
  actualCostCents: number;
  /** Null when no time was logged (the database column holds 0 then). */
  profitPerHourCents: number | null;
  snapshot: CloseoutSnapshot | null;
  /** Why the job ran over, when the maker said at close-out: a code from OVER_REASONS. */
  overReason: OverReason | null;
}

/** Reads a stored snapshot. Anything that does not have the shape gives null, never a guess. */
export function readSnapshot(value: unknown): CloseoutSnapshot | null {
  const s = value as Partial<CloseoutSnapshot> | null;
  if (!s || typeof s !== "object" || (s.v !== 1 && s.v !== 2)) return null;
  if (s.v === 2) {
    const raw = s.rawMinutesByStage as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    for (const value of Object.values(raw)) if (typeof value !== "number") return null;
  }
  const c = s.closeout as Partial<CloseoutResult> | undefined;
  if (!c || !Array.isArray(c.stages) || !Array.isArray(c.working)) return null;
  for (const key of [
    "priceCents",
    "quotedMaterialsCents",
    "quotedExtrasCents",
    "actualMaterialsCents",
    "actualExtrasCents",
    "actualCostCents",
  ] as const) {
    if (typeof s[key] !== "number") return null;
  }
  return s as CloseoutSnapshot;
}

// ---------------------------------------------------------------------------
// Words for time and money gaps
// ---------------------------------------------------------------------------

/** "40 min over", "1 h 5 min under" or "On the quote", from a gap the engine worked out. */
export function timeGapText(differenceMinutes: number): string {
  if (differenceMinutes > 0) return `${formatMinutes(differenceMinutes)} over`;
  if (differenceMinutes < 0) return `${formatMinutes(-differenceMinutes)} under`;
  return "On the quote";
}

/** "$60.00 over", "$12.00 under" or "On the quote". */
export function moneyGapText(gapCents: number): string {
  if (gapCents > 0) return `${formatCents(gapCents)} over`;
  if (gapCents < 0) return `${formatCents(-gapCents)} under`;
  return "On the quote";
}

export type Tone = "good" | "warn" | "neutral";

export const gapTone = (gap: number): Tone => (gap > 0 ? "warn" : gap < 0 ? "good" : "neutral");

/** "$32.13 an hour", "-$12.00 an hour", or the plain reason there is no number. */
export function perHourText(cents: number | null): string {
  return cents === null ? "No time was logged" : `${formatCents(cents)} an hour`;
}

/** A multiplier without trailing zeros: 1.3, 1.175, 2. */
export function multiplierText(multiplier: number): string {
  return String(Number(multiplier.toFixed(3)));
}

// ---------------------------------------------------------------------------
// Is the job on track
// ---------------------------------------------------------------------------

/** A stage that has used at least 80 percent of its quoted time and is not past it. */
export interface NearStageView {
  stage: string;
  percent: number;
  quotedMinutes: number;
  actualMinutes: number;
}

export type JobStanding =
  | { state: "no_time"; over: [] }
  | { state: "on_track"; over: [] }
  | { state: "close"; over: []; near: NearStageView[] }
  | { state: "over"; over: string[]; near?: NearStageView[] };

/**
 * Where the job stands against its quote so far, from the engine's gaps:
 * nothing logged, on track (nothing past what was quoted), close (nothing is
 * past the quote, but a stage has used 80 percent of its time or more), or
 * over (the stages and costs that are). Spent time or money past the quote is
 * "over", even early in the job: it is already more than was allowed.
 *
 * `running` is whether the job is still open or in progress. Only a running
 * job is warned about a stage getting close; a finished one has nothing left to
 * watch. A stage is close by the engine's own rule (`stageUse`), so the line
 * (NEAR_QUOTED_PERCENT) lives in one place.
 */
export function jobStanding(
  n: Pick<JobNumbers, "closeout">,
  hasSpent: boolean,
  running = false,
): JobStanding {
  const c = n.closeout;
  const over: string[] = [];
  for (const s of c.stages) if (s.differenceMinutes > 0) over.push(s.stage);
  if (c.materialsGapCents > 0) over.push("materials");
  if (c.extrasGapCents > 0) over.push("extras");
  const near: NearStageView[] = [];
  if (running) {
    for (const s of c.stages) {
      const use = stageUse(s.quotedMinutes, s.actualMinutes);
      if (use.near && use.percent !== null) {
        near.push({
          stage: s.stage,
          percent: use.percent,
          quotedMinutes: s.quotedMinutes,
          actualMinutes: s.actualMinutes,
        });
      }
    }
  }
  if (over.length > 0)
    return near.length > 0 ? { state: "over", over, near } : { state: "over", over };
  if (near.length > 0) return { state: "close", over: [], near };
  if (c.totalActualMinutes === 0 && !hasSpent) return { state: "no_time", over: [] };
  return { state: "on_track", over: [] };
}

/** "Milling is at 85% of its quoted time (2 h 8 min of 2 h 30 min)." One sentence per stage. */
export function nearStageText(n: NearStageView): string {
  return `${n.stage} is at ${n.percent}% of its quoted time (${formatMinutes(n.actualMinutes)} of ${formatMinutes(n.quotedMinutes)}).`;
}

/** One list in plain words: "Milling", "Milling and materials", "Milling, materials and extras". */
export function listWords(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function standingText(standing: JobStanding): string {
  switch (standing.state) {
    case "no_time":
      return "Nothing is logged yet, so there is nothing to compare.";
    case "on_track":
      return "On track. Nothing is over the quote so far.";
    case "close":
      return "Nothing is over the quote yet, but some time is close to it.";
    case "over":
      return `Over the quote so far: ${listWords(standing.over)}.`;
  }
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

export type SuggestionStatus = "offered" | "accepted" | "edited" | "dismissed";

/** A closed job behind a suggestion, with how that stage went on it. */
export interface SuggestionJob {
  id: string;
  title: string;
  /**
   * Actual over the maker's own estimate for the stage (the time put down before any lesson),
   * 3 places, as the engine judged it. Null when the job was not counted for the stage.
   */
  ratio: number | null;
}

export interface SuggestionView {
  id: string;
  kindId: string;
  kindName: string;
  stage: string;
  multiplier: number;
  status: SuggestionStatus;
  acceptedMultiplier: number | null;
  createdAt: string;
  decidedAt: string | null;
  /** The multiplier now in use for this stage of this kind of work, if any. */
  inUse: number | null;
  jobs: SuggestionJob[];
}

/** What the engine could not judge for a kind of work, with the jobs left out. */
export interface LessonNotes {
  /** Closed jobs of this kind that were looked at. */
  jobCount: number;
  /** How many jobs a stage needs before there is a suggestion. */
  minJobs: number;
  /** Stages with fewer jobs than that. */
  tooFew: { stage: string; jobCount: number }[];
  /** Jobs that quoted a stage but logged no time on it, so were left out of it. */
  skipped: { stage: string; jobs: { id: string; title: string }[] }[];
}

/** Everything the lessons part of a screen needs for one kind of work. */
export interface KindLessons {
  kind: { id: string; name: string } | null;
  /** Undecided suggestions, newest first. */
  offers: SuggestionView[];
  notes: LessonNotes | null;
  /** The multipliers in use now, by stage. */
  multipliers: { stage: string; multiplier: number }[];
}

/**
 * "Milling took 1.3 times your own estimate, over 4 closed jobs." Your own estimate is the
 * time you put down before any lesson from past jobs was applied, so the number is what to
 * multiply your own estimate by, whatever multiplier is in use now.
 */
export function suggestionSentence(
  stage: string,
  multiplier: number,
  jobCount: number,
  clamped = false,
): string {
  const jobs = jobCount === 1 ? "1 closed job" : `${jobCount} closed jobs`;
  const base =
    multiplier === 1
      ? `${stage} took about your own estimate, over ${jobs}.`
      : `${stage} took ${multiplierText(multiplier)} times your own estimate, over ${jobs}.`;
  return clamped ? `${base} The number is held to a sensible limit.` : base;
}

/** Why a stage has no suggestion yet. */
export function tooFewText(stage: string, jobCount: number, minJobs: number): string {
  const have = jobCount === 0 ? "no job" : jobCount === 1 ? "1 job" : `${jobCount} jobs`;
  return `${stage}: ${have} with time logged on it so far. It takes ${minJobs} before there is a suggestion.`;
}

export function skippedText(stage: string, titles: readonly string[]): string {
  const n = titles.length;
  return `${stage}: left out ${n === 1 ? "1 job" : `${n} jobs`} that quoted it but logged no time on it (${titles.join(", ")}).`;
}

/** The most a maker can type for a multiplier, and the least. */
export const MULTIPLIER_LIMITS = { min: 0.1, max: 10 } as const;

/** A typed multiplier, or a plain message. Up to 3 places, between the limits. */
export function readMultiplier(text: string): { value?: number; error?: string } {
  const t = text.trim();
  if (t === "") return { error: "Type a number, like 1.2." };
  const m = /^(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || (m[1] === "" && !m[2])) return { error: "Use numbers only, like 1.2." };
  if ((m[2] ?? "").length > 3) return { error: "Use at most 3 decimal places." };
  const value = Number(t);
  if (value < MULTIPLIER_LIMITS.min || value > MULTIPLIER_LIMITS.max) {
    return {
      error: `Use a number from ${MULTIPLIER_LIMITS.min} to ${MULTIPLIER_LIMITS.max}.`,
    };
  }
  return { value };
}
