// @benchbook/engine: the money math. Pure TypeScript, no dependencies, no I/O.
export { ENGINE_VERSION, type WorkingStep, type Working } from "./working";
export { EngineError, isEngineError, type EngineErrorCode } from "./errors";
export { MAX_INPUT_CENTS, QUANTITY_PLACES, PERCENT_PLACES } from "./numbers";
export { formatCents, parseMoneyToCents, sumCents, changeInCents } from "./money";
export {
  UNITS,
  UNIT_KEYS,
  UNIT_CONVERSIONS,
  isUnit,
  unitInfo,
  unitLabel,
  boardFeet,
  squareFeet,
  linearFeet,
  convertTime,
  type Unit,
  type UnitInfo,
} from "./units";
export {
  computeShopRate,
  type OverheadLine,
  type ShopRateInput,
  type ShopRateResult,
} from "./shop-rate";
export {
  computeQuote,
  FINAL_ROUNDINGS,
  type FinalRounding,
  type MaterialLine,
  type LabourLine,
  type ExtraLine,
  type QuoteInput,
  type QuoteResult,
  type MaterialLineResult,
  type LabourLineResult,
  type ExtraLineResult,
  type StageTotal,
} from "./quote";
export { type StageMinutes } from "./stages";
export {
  computeCloseout,
  type CloseoutInput,
  type CloseoutResult,
  type StageGap,
} from "./closeout";
export {
  suggestMultipliers,
  applyMultipliers,
  type ClosedJob,
  type SuggestOptions,
  type SuggestResult,
  type StageSuggestion,
  type StageWithTooFewJobs,
  type Multipliers,
} from "./suggest";
export {
  rawEstimate,
  type EstimateInput,
  type EstimateLine,
  type EstimateResult,
  type EstimateSource,
} from "./estimate";
export { computeJobCheck, type JobCheckInput, type JobCheckResult } from "./job-check";
export {
  marginFromMarkup,
  markupFromMargin,
  priceFromCostAndMargin,
  priceFromCostAndMarkup,
  marginAndMarkupFromPrice,
  MAX_MARKUP_PERCENT,
  type PriceResult,
} from "./margin";
export { canonicalizeQuote } from "./canonical";
