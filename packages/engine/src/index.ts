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
export {
  computeClosedJobInsights,
  type ClosedGroup,
  type ClosedJobFigures,
  type ClosedJobsInput,
  type ClosedJobsResult,
  type KindFigures,
  type MonthFigures,
  type StageFigures,
  type VersusRate,
} from "./insights";
export {
  computeQuoteOutcomes,
  type QuoteFigures,
  type QuoteKindOutcomes,
  type QuoteOutcomes,
  type QuoteOutcomesResult,
  type QuoteState,
} from "./insights-quotes";
export {
  computeWorkBooked,
  type BookedJob,
  type WorkBookedInput,
  type WorkBookedResult,
} from "./insights-booked";
export {
  computeShopRateCheck,
  SHOP_RATE_CHECK_WEEKS_NEEDED,
  type ShopRateCheckInput,
  type ShopRateCheckResult,
} from "./insights-rate";
export { scaleBars } from "./insights-bars";
export {
  computeChangeFollowUps,
  computeFollowUps,
  computeThisWeek,
  FOLLOW_UP_AFTER_DAYS,
  type ChangeFollowUp,
  type ChangeFollowUpsResult,
  type WaitingChange,
  type FollowUp,
  type FollowUpsResult,
  type ThisWeekInput,
  type ThisWeekResult,
  type WaitingQuote,
} from "./insights-today";
export {
  computeNearQuoted,
  NEAR_QUOTED_PERCENT,
  stageUse,
  type NearQuotedResult,
  type NearStage,
  type StageUse,
  type WatchedJob,
} from "./insights-watch";
export {
  computeLostReasons,
  computeOverReasons,
  computeWinsBySource,
  CUSTOMER_SOURCES,
  LOST_REASONS,
  OVER_REASONS,
  type CustomerSource,
  type LostQuoteFigures,
  type LostReason,
  type LostReasonsResult,
  type OverCount,
  type OverJobFigures,
  type OverReason,
  type OverReasonsResult,
  type ReasonCount,
  type SourceOutcome,
  type SourceQuoteFigures,
  type SourceWinsResult,
} from "./insights-reasons";
export {
  computeCustomerHistory,
  type CustomerHistoryInput,
  type CustomerHistoryResult,
  type CustomerJob,
  type CustomerJobRow,
  type CustomerQuote,
  type CustomerQuoteOutcome,
  type CustomerQuoteRow,
} from "./insights-customer";
