/**
 * Every invalid input makes the engine throw an EngineError with a code.
 * The engine never returns NaN, Infinity or a fraction of a cent.
 */
export type EngineErrorCode =
  /** The input is not the right shape (not an object, not a list, wrong type of field). */
  | "INVALID_INPUT"
  /** A field the engine needs is missing (undefined or null). */
  | "MISSING_FIELD"
  /** A number field holds something that is not a finite number (NaN, Infinity, a string). */
  | "NOT_A_NUMBER"
  /** A money amount is below zero. */
  | "NEGATIVE_MONEY"
  /** A money amount is not a whole number of cents. */
  | "NON_INTEGER_CENTS"
  /** A money amount is above the engine's limit (MAX_INPUT_CENTS). */
  | "MONEY_TOO_LARGE"
  /** A quantity, percent, minutes or hours value is below zero. */
  | "NEGATIVE_NUMBER"
  /** A quantity has more than 3 decimal places, a percent more than 2, money text more than 2. */
  | "TOO_MANY_DECIMALS"
  /** A value is outside its allowed range (for example more than 52 weeks or a fee over 100%). */
  | "OUT_OF_RANGE"
  /** A margin is not at least 0 and under 100. */
  | "MARGIN_OUT_OF_RANGE"
  /** Weeks x hours x billable percent comes to zero hours. */
  | "ZERO_BILLABLE_HOURS"
  /** A calculation per hour was asked for zero hours. */
  | "ZERO_HOURS"
  /** Two lines (or two jobs) in the same list share an id. */
  | "DUPLICATE_ID"
  /** An id is missing or blank. */
  | "INVALID_ID"
  /** A stage key is blank or not a string. */
  | "INVALID_STAGE"
  /** A unit is not one of the engine's units. */
  | "INVALID_UNIT"
  /** The final rounding is not "none", "dollar" or "five_dollars". */
  | "INVALID_ROUNDING"
  /** Text input is not a string. */
  | "INVALID_TEXT"
  /** Money text is empty. */
  | "EMPTY_TEXT"
  /** Money text is not a money amount. */
  | "INVALID_MONEY_TEXT"
  /** An option is not valid (for example minMultiplier above maxMultiplier). */
  | "INVALID_OPTION"
  /** A result would be too large to hold exactly as a JavaScript number. */
  | "RESULT_TOO_LARGE";

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  /** The input field the problem is in, as a path such as "materials[2].quantity", when known. */
  readonly field: string | undefined;

  constructor(code: EngineErrorCode, message: string, field?: string) {
    super(message);
    this.name = "EngineError";
    this.code = code;
    this.field = field;
  }
}

export function isEngineError(value: unknown): value is EngineError {
  return value instanceof EngineError;
}
