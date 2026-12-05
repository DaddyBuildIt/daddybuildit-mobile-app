import { EngineError } from "./errors";
import { QUANTITY_PLACES, readDecimal, requirePlainObject } from "./numbers";

/** Minutes by stage key, for example { milling: 240, joinery: 540 }. Up to 3 decimal places each. */
export type StageMinutes = Record<string, number>;

export const MAX_STAGE_MINUTES = 10_000_000;

/** Reads a StageMinutes object into a Map of thousandths, keeping key order. */
export function readStageMinutes(value: unknown, field: string): Map<string, bigint> {
  const o = requirePlainObject(value, field);
  const out = new Map<string, bigint>();
  for (const key of Object.keys(o)) {
    if (key.trim() === "") {
      throw new EngineError("INVALID_STAGE", `${field} has a blank stage name.`, field);
    }
    out.set(key, readDecimal(o[key], `${field}.${key}`, QUANTITY_PLACES, MAX_STAGE_MINUTES));
  }
  return out;
}
