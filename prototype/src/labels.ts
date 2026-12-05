// The words for each one-tap fact. The codes and their order come from the
// engine, so the phone and the full app agree. Only the words live here.
import {
  CUSTOMER_SOURCES,
  LOST_REASONS,
  OVER_REASONS,
  type CustomerSource,
  type LostReason,
  type OverReason,
} from "@benchbook/engine";

export const LOST_LABELS: Record<LostReason, string> = {
  price: "Price",
  timing: "Timing",
  went_elsewhere: "Went with someone else",
  no_answer: "Never answered",
  changed_mind: "Changed their mind",
  other: "Other",
};

export const OVER_LABELS: Record<OverReason, string> = {
  underestimated: "I quoted too little time",
  customer_changes: "The customer changed things",
  materials: "Materials",
  rework: "Had to redo work",
  interruptions: "Interruptions",
  other: "Other",
};

export const SOURCE_LABELS: Record<CustomerSource, string> = {
  word_of_mouth: "Word of mouth",
  repeat: "Repeat customer",
  website: "My website",
  social: "Social media",
  marketplace: "A marketplace",
  show_or_market: "A show or market",
  other: "Other",
};

/** Choices in the engine's order, as [code, words]. */
export const LOST_OPTIONS: [LostReason, string][] = LOST_REASONS.map((c) => [c, LOST_LABELS[c]]);
export const OVER_OPTIONS: [OverReason, string][] = OVER_REASONS.map((c) => [c, OVER_LABELS[c]]);
export const SOURCE_OPTIONS: [CustomerSource, string][] = CUSTOMER_SOURCES.map((c) => [
  c,
  SOURCE_LABELS[c],
]);

export function isLostReason(v: unknown): v is LostReason {
  return typeof v === "string" && (LOST_REASONS as readonly string[]).includes(v);
}
export function isOverReason(v: unknown): v is OverReason {
  return typeof v === "string" && (OVER_REASONS as readonly string[]).includes(v);
}
export function isCustomerSource(v: unknown): v is CustomerSource {
  return typeof v === "string" && (CUSTOMER_SOURCES as readonly string[]).includes(v);
}
