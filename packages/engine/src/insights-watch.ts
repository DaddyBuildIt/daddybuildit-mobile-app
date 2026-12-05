import { EngineError } from "./errors";
import { requireArray, requireObject, requireString, toSafe } from "./numbers";
import { readStageMinutes } from "./stages";

/**
 * Shop numbers, part 6: a job getting close to its quoted time. Pure functions.
 * A stage is "close" once the time logged on it reaches NEAR_QUOTED_PERCENT of
 * the minutes quoted for it, and stops being "close" the moment it goes past
 * the quote (the job's own "over" wording takes it from there). Times are
 * minutes, up to 3 places, as everywhere in the engine.
 */

/** A stage with this share of its quoted time logged (or more) is close to its quote. */
export const NEAR_QUOTED_PERCENT = 80;

export interface StageUse {
  /** Logged over quoted, whole percent, the part of a percent dropped. Null when nothing was quoted. */
  percent: number | null;
  /** At least NEAR_QUOTED_PERCENT of the quote is used and it is not past 100 percent. */
  near: boolean;
  /** More time is logged than was quoted (or any was, on a stage with no quote). */
  over: boolean;
}

const scaled = (minutes: unknown, field: string): bigint => {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 0) {
    throw new EngineError("INVALID_INPUT", `${field} must be a number of minutes.`, field);
  }
  return BigInt(Math.round(minutes * 1000));
};

const useOf = (quoted: bigint, logged: bigint): StageUse => {
  if (quoted <= 0n) return { percent: null, near: false, over: logged > 0n };
  return {
    percent: toSafe((logged * 100n) / quoted, "percent"),
    near: logged * 100n >= quoted * BigInt(NEAR_QUOTED_PERCENT) && logged <= quoted,
    over: logged > quoted,
  };
};

/** How much of a stage's quoted time has been used. */
export function stageUse(quotedMinutes: number, loggedMinutes: number): StageUse {
  return useOf(scaled(quotedMinutes, "quotedMinutes"), scaled(loggedMinutes, "loggedMinutes"));
}

export interface WatchedJob {
  id: string;
  /** Minutes quoted by stage, on the version the job is on. */
  quotedMinutesByStage: Record<string, number>;
  /** Each time entry still standing (corrected ones left out). */
  loggedEntries: { stage: string; minutes: number }[];
}

export interface NearStage {
  stage: string;
  quotedMinutes: number;
  loggedMinutes: number;
  percent: number;
}

export interface NearQuotedResult {
  /** Jobs with at least one stage close to its quoted time. */
  count: number;
  /** The first of them, in the order handed in. */
  firstJobId: string | null;
  jobs: { id: string; stages: NearStage[] }[];
}

/** Which running jobs have a stage close to its quoted time. */
export function computeNearQuoted(input: { jobs: WatchedJob[] }): NearQuotedResult {
  const o = requireObject(input, "input");
  const out: { id: string; stages: NearStage[] }[] = [];
  requireArray(o.jobs, "jobs").forEach((raw, i) => {
    const f = `jobs[${i}]`;
    const j = requireObject(raw, f);
    const id = requireString(j.id, `${f}.id`);
    const quoted = readStageMinutes(j.quotedMinutesByStage, `${f}.quotedMinutesByStage`);
    const logged = new Map<string, bigint>();
    requireArray(j.loggedEntries, `${f}.loggedEntries`).forEach((e, k) => {
      const entry = requireObject(e, `${f}.loggedEntries[${k}]`);
      const stage = requireString(entry.stage, `${f}.loggedEntries[${k}].stage`);
      logged.set(
        stage,
        (logged.get(stage) ?? 0n) + scaled(entry.minutes, `${f}.loggedEntries[${k}].minutes`),
      );
    });
    const stages: NearStage[] = [];
    for (const [stage, q] of quoted) {
      const l = logged.get(stage) ?? 0n;
      const use = useOf(q, l);
      if (use.near && use.percent !== null) {
        stages.push({
          stage,
          quotedMinutes: Number(q) / 1000,
          loggedMinutes: Number(l) / 1000,
          percent: use.percent,
        });
      }
    }
    if (stages.length > 0) out.push({ id, stages });
  });
  return { count: out.length, firstJobId: out[0]?.id ?? null, jobs: out };
}
