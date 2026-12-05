import { EngineError } from "./errors";
import {
  checkUniqueIds,
  formatScaled,
  QUANTITY_PLACES,
  readDecimal,
  requireArray,
  requireId,
  requireObject,
  requirePlainObject,
  requireStage,
  roundDiv,
  scaledToNumber,
} from "./numbers";
import { MAX_STAGE_MINUTES, type StageMinutes } from "./stages";
import { step, type Working } from "./working";

/**
 * The maker's own estimate: the minutes they put down before any lesson from past jobs
 * was applied. Suggestions are judged against this number, never against the quoted
 * minutes, so a lesson in use does not make later jobs look "on time" and get offered
 * for removal.
 */

export interface EstimateInput {
  /** The quote's labour lines: id, stage and the minutes quoted (after any lesson). */
  labour: { id: string; stage: string; minutes: number }[];
  /** Labour line id to the multiplier that was applied to it, if any was. */
  lessonsApplied?: Record<string, number> | null;
  /**
   * Labour line id to the minutes the maker had typed just before the lesson was applied.
   * Stored from 2026-12-05 (engine 1.1.0). Older quotes do not have it.
   */
  rawMinutes?: Record<string, number> | null;
}

/**
 * Where a line's estimate came from:
 * - `no_lesson`: no lesson was applied, so the quoted minutes are the maker's own.
 * - `typed`: the minutes the maker typed before the lesson, stored with the quote, and the
 *   lesson applied to them still gives the quoted minutes.
 * - `worked_back`: quoted minutes / the multiplier, to 3 places, half up. Used for quotes
 *   stored before the typed minutes were kept, and for a line the maker changed by hand
 *   after the lesson was applied.
 */
export type EstimateSource = "no_lesson" | "typed" | "worked_back";

export interface EstimateLine {
  id: string;
  stage: string;
  /** Minutes quoted. */
  minutes: number;
  /** The maker's own estimate, up to 3 places. */
  rawMinutes: number;
  /** The lesson applied to the line, or null. */
  multiplier: number | null;
  source: EstimateSource;
}

export interface EstimateResult {
  /** The maker's own estimate by stage, in the order each stage first appears. */
  minutesByStage: StageMinutes;
  lines: EstimateLine[];
  working: Working;
}

const P = QUANTITY_PLACES;
const MAX_MULTIPLIER = 1_000;

function readMap(value: unknown, field: string): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  return requirePlainObject(value, field);
}

export function rawEstimate(input: EstimateInput): EstimateResult {
  const o = requireObject(input, "input");
  const labour = requireArray(o.labour, "labour");
  const lessons = readMap(o.lessonsApplied, "lessonsApplied");
  const typed = readMap(o.rawMinutes, "rawMinutes");

  const byStage = new Map<string, bigint>();
  const lines: EstimateLine[] = [];
  const working: Working = [];
  labour.forEach((raw, i) => {
    const f = `labour[${i}]`;
    const l = requireObject(raw, f);
    const id = requireId(l.id, `${f}.id`);
    const stage = requireStage(l.stage, `${f}.stage`);
    const minutes = readDecimal(l.minutes, `${f}.minutes`, P, MAX_STAGE_MINUTES);

    let estimate = minutes;
    let multiplier: bigint | null = null;
    let source: EstimateSource = "no_lesson";
    if (Object.prototype.hasOwnProperty.call(lessons, id)) {
      multiplier = readDecimal(lessons[id], `lessonsApplied.${id}`, P, MAX_MULTIPLIER);
      if (multiplier === 0n) {
        throw new EngineError(
          "INVALID_INPUT",
          `lessonsApplied.${id} must be more than 0.`,
          `lessonsApplied.${id}`,
        );
      }
      const given = Object.prototype.hasOwnProperty.call(typed, id)
        ? readDecimal(typed[id], `rawMinutes.${id}`, P, MAX_STAGE_MINUTES)
        : null;
      // The lesson, applied the way applyMultipliers does: whole minutes, half up.
      const gives = given === null ? null : roundDiv(given * multiplier, 1_000_000n) * 1000n;
      if (given !== null && gives === minutes) {
        estimate = given;
        source = "typed";
        working.push(
          step(
            `${stage} estimate`,
            `you typed ${formatScaled(given, P)} minutes; x ${formatScaled(multiplier, P)} from past jobs gave ${formatScaled(minutes, P)}`,
            `${formatScaled(estimate, P)} minutes`,
          ),
        );
      } else {
        // thousandths of a minute: minutes (x1000) / multiplier (x1000), kept at x1000.
        estimate = roundDiv(minutes * 1000n, multiplier);
        source = "worked_back";
        working.push(
          step(
            `${stage} estimate`,
            `${formatScaled(minutes, P)} quoted minutes / ${formatScaled(multiplier, P)} from past jobs`,
            `${formatScaled(estimate, P)} minutes`,
          ),
        );
      }
    }
    byStage.set(stage, (byStage.get(stage) ?? 0n) + estimate);
    lines.push({
      id,
      stage,
      minutes: scaledToNumber(minutes, P, "minutes"),
      rawMinutes: scaledToNumber(estimate, P, "minutes"),
      multiplier: multiplier === null ? null : scaledToNumber(multiplier, P, "multiplier"),
      source,
    });
  });
  checkUniqueIds(
    lines.map((l) => l.id),
    "labour",
  );

  const minutesByStage: StageMinutes = {};
  for (const [stage, total] of byStage) {
    minutesByStage[stage] = scaledToNumber(total, P, "minutes");
    working.push(
      step(
        `${stage}, your own estimate`,
        lines.some((l) => l.stage === stage && l.source !== "no_lesson")
          ? "before any lesson from past jobs"
          : "no lesson from past jobs was applied",
        `${formatScaled(total, P)} minutes`,
      ),
    );
  }
  return { minutesByStage, lines, working };
}
