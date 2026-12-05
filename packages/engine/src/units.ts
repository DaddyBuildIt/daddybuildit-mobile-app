import { EngineError } from "./errors";
import { QUANTITY_PLACES, readDecimal, readWhole, roundDiv, scaledToNumber } from "./numbers";

export type Unit = "each" | "board_foot" | "square_foot" | "linear_foot" | "hour" | "minute";

export interface UnitInfo {
  key: Unit;
  /** Label for a quantity of one: "board foot". */
  label: string;
  /** Label for any other quantity: "board feet". */
  pluralLabel: string;
  /** Short label for tight spaces: "bd ft". */
  shortLabel: string;
  measures: "count" | "volume" | "area" | "length" | "time";
}

/** The one table of units. Order is the order to show them in a picker. */
export const UNITS: readonly UnitInfo[] = Object.freeze([
  { key: "each", label: "each", pluralLabel: "each", shortLabel: "ea", measures: "count" },
  {
    key: "board_foot",
    label: "board foot",
    pluralLabel: "board feet",
    shortLabel: "bd ft",
    measures: "volume",
  },
  {
    key: "square_foot",
    label: "square foot",
    pluralLabel: "square feet",
    shortLabel: "sq ft",
    measures: "area",
  },
  {
    key: "linear_foot",
    label: "linear foot",
    pluralLabel: "linear feet",
    shortLabel: "lin ft",
    measures: "length",
  },
  { key: "hour", label: "hour", pluralLabel: "hours", shortLabel: "hr", measures: "time" },
  { key: "minute", label: "minute", pluralLabel: "minutes", shortLabel: "min", measures: "time" },
] as const satisfies readonly UnitInfo[]);
// Freeze each entry too, so no caller can change a label the working is written with.
for (const u of UNITS) Object.freeze(u);

export const UNIT_KEYS: readonly Unit[] = Object.freeze(UNITS.map((u) => u.key));

/** The one table of conversions the engine uses. */
export const UNIT_CONVERSIONS = Object.freeze({
  /** A board foot is 12 x 12 x 1 inches. */
  cubicInchesPerBoardFoot: 144,
  squareInchesPerSquareFoot: 144,
  inchesPerFoot: 12,
  minutesPerHour: 60,
});

export function isUnit(value: unknown): value is Unit {
  return typeof value === "string" && (UNIT_KEYS as readonly string[]).includes(value);
}

export function unitInfo(unit: Unit): UnitInfo {
  const info = UNITS.find((u) => u.key === unit);
  if (!info)
    throw new EngineError(
      "INVALID_UNIT",
      `"${String(unit)}" is not a unit the engine knows.`,
      "unit",
    );
  return info;
}

/** "board foot" for a quantity of exactly 1, "board feet" otherwise (or when no quantity is given). */
export function unitLabel(unit: Unit, quantity?: number): string {
  const info = unitInfo(unit);
  return quantity === 1 ? info.label : info.pluralLabel;
}

const MAX_INCHES = 100_000;
const MAX_COUNT = 1_000_000;
const P = QUANTITY_PLACES;

/**
 * Board feet in `count` pieces of rough lumber:
 * thickness x width x length (all inches) / 144 x count,
 * rounded half up to 3 decimal places so it can be used as a quantity.
 * boardFeet(2, 8, 96, 3) is 32 (2 x 8 x 96 x 3 = 4,608 cubic inches, / 144 = 32).
 */
export function boardFeet(
  thicknessInches: number,
  widthInches: number,
  lengthInches: number,
  count = 1,
): number {
  const t = readDecimal(thicknessInches, "thicknessInches", P, MAX_INCHES);
  const w = readDecimal(widthInches, "widthInches", P, MAX_INCHES);
  const l = readDecimal(lengthInches, "lengthInches", P, MAX_INCHES);
  const c = readWhole(count, "count", MAX_COUNT);
  // t, w, l are thousandths: t x w x l is at scale 10^9. Result at scale 10^3.
  const scaled = roundDiv(
    t * w * l * c * 1000n,
    1_000_000_000n * BigInt(UNIT_CONVERSIONS.cubicInchesPerBoardFoot),
  );
  return scaledToNumber(scaled, P, "board feet");
}

/** Square feet in `count` panels: width x length (inches) / 144 x count, half up to 3 places. */
export function squareFeet(widthInches: number, lengthInches: number, count = 1): number {
  const w = readDecimal(widthInches, "widthInches", P, MAX_INCHES);
  const l = readDecimal(lengthInches, "lengthInches", P, MAX_INCHES);
  const c = readWhole(count, "count", MAX_COUNT);
  const scaled = roundDiv(
    w * l * c * 1000n,
    1_000_000n * BigInt(UNIT_CONVERSIONS.squareInchesPerSquareFoot),
  );
  return scaledToNumber(scaled, P, "square feet");
}

/** Linear feet in `count` pieces: length (inches) / 12 x count, half up to 3 places. */
export function linearFeet(lengthInches: number, count = 1): number {
  const l = readDecimal(lengthInches, "lengthInches", P, MAX_INCHES);
  const c = readWhole(count, "count", MAX_COUNT);
  const scaled = roundDiv(l * c, BigInt(UNIT_CONVERSIONS.inchesPerFoot));
  return scaledToNumber(scaled, P, "linear feet");
}

/** Minutes to hours or hours to minutes (the only units that convert), half up to 3 places. */
export function convertTime(
  quantity: number,
  from: "hour" | "minute",
  to: "hour" | "minute",
): number {
  if (!(from === "hour" || from === "minute") || !(to === "hour" || to === "minute")) {
    throw new EngineError("INVALID_UNIT", "Only hours and minutes convert.", "unit");
  }
  const q = readDecimal(quantity, "quantity", P, 100_000_000);
  if (from === to) return scaledToNumber(q, P, "quantity");
  const per = BigInt(UNIT_CONVERSIONS.minutesPerHour);
  const scaled = from === "hour" ? q * per : roundDiv(q, per);
  return scaledToNumber(scaled, P, "quantity");
}
