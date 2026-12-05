import {
  CUSTOMER_SOURCES,
  LOST_REASONS,
  OVER_REASONS,
  type CustomerSource,
  type LostReason,
  type OverReason,
} from "@benchbook/engine";
import { formatSavedAt } from "./format-time";

/**
 * The words for the one-tap facts: why a quote was lost, why a job ran over and
 * where a customer came from. The codes are the engine's lists; a unit test
 * proves each code has a label and no label is extra.
 */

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

export type FactOption = { value: string; label: string };

/** The choices for a one-tap question, in the engine's fixed order. */
export const LOST_OPTIONS: FactOption[] = LOST_REASONS.map((value) => ({
  value,
  label: LOST_LABELS[value],
}));
export const OVER_OPTIONS: FactOption[] = OVER_REASONS.map((value) => ({
  value,
  label: OVER_LABELS[value],
}));
export const SOURCE_OPTIONS: FactOption[] = CUSTOMER_SOURCES.map((value) => ({
  value,
  label: SOURCE_LABELS[value],
}));

/** What the screen shows for a code the server sent. A code this build does not know is left out. */
export function lostLabel(code: string | null | undefined): string | null {
  return code && code in LOST_LABELS ? LOST_LABELS[code as LostReason] : null;
}
export function overLabel(code: string | null | undefined): string | null {
  return code && code in OVER_LABELS ? OVER_LABELS[code as OverReason] : null;
}
export function sourceLabel(code: string | null | undefined): string | null {
  return code && code in SOURCE_LABELS ? SOURCE_LABELS[code as CustomerSource] : null;
}

/** The customer opening a quote's link, as the quote page shows it. */
export interface OpenedFigures {
  firstOpenedAt: string | null;
  lastOpenedAt: string | null;
  timesOpened: number;
}

/** "Opened 3 times. Last opened Dec 3, 2026, 4:10 PM." or "Not opened yet." */
export function openedLine(opened: OpenedFigures, timeZone: string): string {
  if (opened.timesOpened <= 0) return "Not opened yet.";
  const last = opened.lastOpenedAt ?? opened.firstOpenedAt;
  const when = last ? formatSavedAt(last, timeZone) : null;
  if (opened.timesOpened === 1) {
    return when ? `Opened once, on ${when}.` : "Opened once.";
  }
  return when
    ? `Opened ${opened.timesOpened} times. Last opened ${when}.`
    : `Opened ${opened.timesOpened} times.`;
}

/** The short note under a quote to follow up: "Opened 2 days ago, no answer yet". */
export function followUpOpenedNote(q: { opened: boolean; daysSinceOpened: number | null }): string {
  if (!q.opened || q.daysSinceOpened === null) return "Not opened yet";
  if (q.daysSinceOpened <= 0) return "Opened today";
  if (q.daysSinceOpened === 1) return "Opened yesterday, no answer yet";
  return `Opened ${q.daysSinceOpened} days ago, no answer yet`;
}
