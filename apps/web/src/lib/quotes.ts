import type { LostReason, QuoteInput, QuoteResult } from "@benchbook/engine";

/**
 * The engine input as a draft keeps it: the engine reads every field but two. `lessonsApplied`
 * says which labour lines (by line id) already had "what your past jobs taught you" applied,
 * and with what multiplier, so the same lessons can never be applied to the same line twice,
 * not even after saving and reopening. `rawMinutes` keeps what the maker typed on those lines
 * before the lesson. `computeQuote` ignores both and neither is in the fingerprint; the
 * engine's `rawEstimate` reads them.
 */
export type StoredQuoteInput = QuoteInput & {
  lessonsApplied?: Record<string, number>;
  /**
   * Labour line id to the minutes the maker typed before the lesson was applied (only lines
   * in `lessonsApplied`). Kept so suggestions are judged against the maker's own estimate.
   */
  rawMinutes?: Record<string, number>;
};

/**
 * Quotes: the shapes the API sends, the limits and the plain wording shared
 * by the screens and the server. No money math here.
 */

export const QUOTE_STATUSES = [
  "draft",
  "sent",
  "approved",
  "declined",
  "expired",
  "cancelled",
] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export const STATUS_LABEL: Record<QuoteStatus, string> = {
  draft: "Draft",
  sent: "Sent",
  approved: "Approved",
  declined: "Declined",
  expired: "Expired",
  cancelled: "Cancelled",
};

export const QUOTE_LIMITS = {
  title: 200,
  name: 200,
  stage: 40,
  unit: 30,
  materials: 100,
  labour: 60,
  extras: 50,
  customerLines: 50,
  /** Minutes on one labour line (the engine allows more; this is about 19 years of work). */
  minutes: 10_000_000,
  quantity: 1_000_000,
  /** The same as the pricing engine and the database: 0 to 1000 percent. */
  wastePercent: 1000,
} as const;

/** One line of "what you get", as the maker wrote it. Never a price or a cost. */
export interface CustomerLine {
  description: string;
  quantity: number | null;
  unit: string | null;
}

/** What the customer will see. Exactly these five keys, nothing else. */
export interface CustomerCopy {
  shopName: string;
  title: string;
  lines: CustomerLine[];
  totalCents: number;
  depositCents: number;
  /** For a change to a job: why it changed and the total before it. Absent for a first quote. */
  change?: { reason: string; earlierTotalCents: number } | null;
}

export interface QuoteListItem {
  id: string;
  title: string;
  status: QuoteStatus;
  customerName: string | null;
  priceCents: number;
  depositCents: number;
  versionNo: number;
  updatedAt: string;
}

export interface QuoteKind {
  id: string;
  name: string;
  stages: string[];
  stageMultipliers: Record<string, number>;
}

export interface QuoteVersionView {
  id: string;
  versionNo: number;
  /** True while the version has not been sent: the only one that can change. */
  isDraft: boolean;
  sentAt: string | null;
  engineVersion: string;
  input: StoredQuoteInput;
  result: QuoteResult;
  customerLines: CustomerLine[];
  createdAt: string;
}

export interface EarlierVersion {
  versionNo: number;
  priceCents: number;
  depositCents: number;
  sentAt: string | null;
  createdAt: string;
  /** True for the version of a change to a job that was dropped: it never counts. */
  dropped?: boolean;
}

/** What makes a quote version a change to a job. */
export interface QuoteChange {
  jobId: string;
  /** Why the job changed, in the maker's words. */
  reason: string;
  /** The total of the version the job had when the change started. */
  earlierTotalCents: number;
}

export interface QuoteDetail {
  id: string;
  title: string;
  status: QuoteStatus;
  customer: { id: string; name: string } | null;
  jobType: QuoteKind | null;
  createdAt: string;
  updatedAt: string;
  version: QuoteVersionView;
  earlierVersions: EarlierVersion[];
  /** The shop's current rate: what the draft would be priced at now. Null when none is set. */
  shopRateCents: number | null;
  /** The job made from this quote, if one was. */
  jobId?: string | null;
  /** When the newest version is a change to the job: its reason and the earlier total. */
  change?: QuoteChange | null;
  /** Why the customer said no, when the maker said (a declined quote only). */
  lostReason?: LostReason | null;
  /**
   * The customer opening the current link: the newest link made for a version
   * that counts. Null when the quote has no link yet. `timesOpened` 0 (and no
   * times) is "not opened yet".
   */
  opened?: LinkOpened | null;
}

/** When the customer opened one link, as the database recorded it. */
export interface LinkOpened {
  linkCreatedAt: string;
  firstOpenedAt: string | null;
  lastOpenedAt: string | null;
  timesOpened: number;
}

/** What a 409 "the price changed" carries, so the screen can refresh. */
export interface PriceNumbers {
  shopRateCents: number;
  priceCents: number;
  depositCents: number;
  costCents: number;
  profitCents: number;
}

/** "2 h 30 min", "45 min", "3 h", "0 min". Whole minutes in, never decimal hours. */
export function formatMinutes(total: number): string {
  const minutes = Math.max(0, Math.round(total));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
