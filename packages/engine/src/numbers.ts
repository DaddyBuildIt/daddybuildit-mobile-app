// Exact number handling. Every decimal input is turned into a scaled BigInt
// (a quantity with 3 places becomes thousandths, a percent with 2 places becomes
// hundredths), all math is done on BigInts, and each result is rounded once.
import { EngineError } from "./errors";

/** Largest money amount the engine accepts as input: $1,000,000,000.00. */
export const MAX_INPUT_CENTS = 100_000_000_000;
/** Decimal places allowed in a quantity (also minutes, hours, weeks, multipliers). */
export const QUANTITY_PLACES = 3;
/** Decimal places allowed in a percent. */
export const PERCENT_PLACES = 2;

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export function pow10(places: number): bigint {
  return 10n ** BigInt(places);
}

/** n / d rounded to a whole number, half away from zero (0.5 goes up, -0.5 goes to -1). */
export function roundDiv(n: bigint, d: bigint): bigint {
  if (d === 0n) throw new EngineError("ZERO_HOURS", "Cannot divide by zero.");
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const neg = n < 0n;
  const abs = neg ? -n : n;
  let q = abs / d;
  if ((abs % d) * 2n >= d) q += 1n;
  return neg ? -q : q;
}

/** n / d rounded up to a whole number, for n >= 0 and d > 0. */
export function ceilDiv(n: bigint, d: bigint): bigint {
  return (n + d - 1n) / d;
}

/** A BigInt result as a plain number, refusing anything that would not be exact. */
export function toSafe(value: bigint, field: string): number {
  if (value > MAX_SAFE || value < -MAX_SAFE) {
    throw new EngineError(
      "RESULT_TOO_LARGE",
      `The ${field} is too large to work out exactly. Check the numbers.`,
      field,
    );
  }
  const n = Number(value);
  return n === 0 ? 0 : n;
}

/** A scaled BigInt (for example thousandths) as a plain number. */
export function scaledToNumber(value: bigint, places: number, field: string): number {
  const n = toSafe(value, field) / Number(pow10(places));
  return n === 0 ? 0 : n;
}

function describe(field: string): string {
  return field;
}

export function requireObject(value: unknown, field: string): Record<string, unknown> {
  if (value === undefined || value === null) {
    throw new EngineError("MISSING_FIELD", `${describe(field)} is missing.`, field);
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new EngineError("INVALID_INPUT", `${describe(field)} must be an object.`, field);
  }
  return value as Record<string, unknown>;
}

export function requireArray(value: unknown, field: string): unknown[] {
  if (value === undefined || value === null) {
    throw new EngineError("MISSING_FIELD", `${describe(field)} is missing.`, field);
  }
  if (!Array.isArray(value)) {
    throw new EngineError("INVALID_INPUT", `${describe(field)} must be a list.`, field);
  }
  // Array.from turns a hole ([a, , b]) into undefined, so it is checked like any other entry
  // instead of being skipped by map.
  return Array.from(value);
}

/** An object made with {} or Object.create(null), not a Map or another kind of object. */
export function requirePlainObject(value: unknown, field: string): Record<string, unknown> {
  const o = requireObject(value, field);
  if (Object.prototype.toString.call(o) !== "[object Object]") {
    throw new EngineError("INVALID_INPUT", `${describe(field)} must be a plain object.`, field);
  }
  return o;
}

export function requireString(value: unknown, field: string): string {
  if (value === undefined || value === null) {
    throw new EngineError("MISSING_FIELD", `${describe(field)} is missing.`, field);
  }
  if (typeof value !== "string") {
    throw new EngineError("INVALID_INPUT", `${describe(field)} must be text.`, field);
  }
  return value;
}

export function requireId(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new EngineError("INVALID_ID", `${describe(field)} must be a non-blank id.`, field);
  }
  return value;
}

export function requireStage(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new EngineError(
      "INVALID_STAGE",
      `${describe(field)} must be a non-blank stage name.`,
      field,
    );
  }
  return value;
}

/** Checks ids in one list are unique. */
export function checkUniqueIds(ids: string[], field: string): void {
  const seen = new Set<string>();
  ids.forEach((id, i) => {
    if (seen.has(id)) {
      throw new EngineError(
        "DUPLICATE_ID",
        `Two entries in ${field} share the id "${id}".`,
        `${field}[${i}].id`,
      );
    }
    seen.add(id);
  });
}

function requireFiniteNumber(value: unknown, field: string): number {
  if (value === undefined || value === null) {
    throw new EngineError("MISSING_FIELD", `${describe(field)} is missing.`, field);
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new EngineError("NOT_A_NUMBER", `${describe(field)} must be a number.`, field);
  }
  return value;
}

/** Whole cents, zero or more, at most MAX_INPUT_CENTS. */
export function readCents(value: unknown, field: string): bigint {
  const n = requireFiniteNumber(value, field);
  if (!Number.isInteger(n)) {
    throw new EngineError("NON_INTEGER_CENTS", `${describe(field)} must be whole cents.`, field);
  }
  if (n < 0) {
    throw new EngineError("NEGATIVE_MONEY", `${describe(field)} cannot be below zero.`, field);
  }
  if (n > MAX_INPUT_CENTS) {
    throw new EngineError(
      "MONEY_TOO_LARGE",
      `${describe(field)} is more than the $1,000,000,000.00 limit.`,
      field,
    );
  }
  return BigInt(n);
}

/** Whole cents that may be below zero, for formatting. */
export function readSignedCents(value: unknown, field: string): number {
  const n = requireFiniteNumber(value, field);
  if (!Number.isInteger(n)) {
    throw new EngineError("NON_INTEGER_CENTS", `${describe(field)} must be whole cents.`, field);
  }
  if (!Number.isSafeInteger(n)) {
    throw new EngineError(
      "RESULT_TOO_LARGE",
      `${describe(field)} is too large to show exactly.`,
      field,
    );
  }
  return n === 0 ? 0 : n;
}

/**
 * A decimal number with at most `places` decimal places, zero or more, at most `max`,
 * returned scaled (for places 3: 2.125 becomes 2125n). Reads the number's own shortest
 * decimal form, so 0.1 is exactly one tenth. More places throws TOO_MANY_DECIMALS.
 */
export function readDecimal(value: unknown, field: string, places: number, max: number): bigint {
  const n = requireFiniteNumber(value, field);
  if (n < 0) {
    throw new EngineError("NEGATIVE_NUMBER", `${describe(field)} cannot be below zero.`, field);
  }
  const s = String(n === 0 ? 0 : n);
  if (s.includes("e")) {
    if (s.includes("e-")) {
      throw new EngineError(
        "TOO_MANY_DECIMALS",
        `${describe(field)} can have at most ${places} decimal places.`,
        field,
      );
    }
    throw new EngineError("OUT_OF_RANGE", `${describe(field)} is too large.`, field);
  }
  const dot = s.indexOf(".");
  const whole = dot === -1 ? s : s.slice(0, dot);
  const frac = dot === -1 ? "" : s.slice(dot + 1);
  if (frac.length > places) {
    throw new EngineError(
      "TOO_MANY_DECIMALS",
      `${describe(field)} can have at most ${places} decimal places.`,
      field,
    );
  }
  const scaled = BigInt(whole + frac.padEnd(places, "0"));
  if (scaled > BigInt(max) * pow10(places)) {
    throw new EngineError("OUT_OF_RANGE", `${describe(field)} can be at most ${max}.`, field);
  }
  return scaled;
}

/** A whole number, zero or more, at most `max`. */
export function readWhole(value: unknown, field: string, max: number): bigint {
  const n = requireFiniteNumber(value, field);
  if (!Number.isInteger(n)) {
    throw new EngineError("INVALID_INPUT", `${describe(field)} must be a whole number.`, field);
  }
  if (n < 0) {
    throw new EngineError("NEGATIVE_NUMBER", `${describe(field)} cannot be below zero.`, field);
  }
  if (n > max) {
    throw new EngineError("OUT_OF_RANGE", `${describe(field)} can be at most ${max}.`, field);
  }
  return BigInt(n);
}

function groupThousands(digits: string): string {
  let out = "";
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += ",";
    out += digits[i];
  }
  return out;
}

/**
 * A scaled BigInt as text with thousands commas and no trailing zeros:
 * formatScaled(42500n, 3) is "42.5"; formatScaled(1234000n, 3) is "1,234".
 */
export function formatScaled(value: bigint, places: number): string {
  const neg = value < 0n;
  const a = neg ? -value : value;
  const p = pow10(places);
  const whole = groupThousands((a / p).toString());
  let frac = places > 0 ? (a % p).toString().padStart(places, "0") : "";
  frac = frac.replace(/0+$/, "");
  return (neg ? "-" : "") + whole + (frac ? "." + frac : "");
}

/** n / d to `places` decimal places, half away from zero, as text without trailing zeros. */
export function formatRatio(n: bigint, d: bigint, places: number): string {
  return formatScaled(roundDiv(n * pow10(places), d), places);
}

/** A percent from a ratio, n / d x 100, rounded half away from zero to 2 places. Null when d is 0. */
export function percentOf(n: bigint, d: bigint, field: string): number | null {
  if (d === 0n) return null;
  return scaledToNumber(roundDiv(n * 10000n, d), 2, field);
}

/** Cents as "$1,234.56" or "-$5.00". */
export function centsText(cents: bigint): string {
  const neg = cents < 0n;
  const a = neg ? -cents : cents;
  const dollars = groupThousands((a / 100n).toString());
  const rem = (a % 100n).toString().padStart(2, "0");
  return (neg ? "-" : "") + "$" + dollars + "." + rem;
}

/** A percent held in hundredths, as "30%" or "12.5%". */
export function percentText(hundredths: bigint): string {
  return formatScaled(hundredths, 2) + "%";
}
