import type { ChangeOrderView } from "./change-orders";
import type { CloseoutView, JobNumbers } from "./closeout";
import { formatMinutes } from "./quotes";

/**
 * Jobs: the shapes the API sends and the plain wording shared by the screens
 * and the server. Time is whole minutes and money is whole cents. No money
 * math here: totals come from `@benchbook/engine` (`sumCents`).
 */

export type JobStatus = "open" | "in_progress" | "done" | "closed" | "cancelled";

/** What a maker may set by hand. `closed` comes only from the close-out route. */
export type SettableJobStatus = "in_progress" | "done" | "cancelled";

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  open: "Ready to work",
  in_progress: "In progress",
  done: "Work done",
  closed: "Closed",
  cancelled: "Cancelled",
};

/** The one stage a job gets when its quote has no kind of work and no labour lines. */
export const DEFAULT_STAGE = "Work";

/** The most one time entry can hold: seven days. Matches the database. */
export const MAX_ENTRY_MINUTES = 10_080;

export type ExpenseKind = "material" | "extra";

export const EXPENSE_KIND_LABEL: Record<ExpenseKind, string> = {
  material: "Material",
  extra: "Extra",
};

/** One stage of a job: what the approved quote allowed, and what has been logged. */
export interface JobStageView {
  key: string;
  quotedMinutes: number;
  loggedMinutes: number;
}

export interface TimeEntryView {
  id: string;
  stage: string;
  minutes: number;
  startedAt: string | null;
  endedAt: string | null;
  note: string | null;
  createdAt: string;
  /** The entry that replaced this one, when it was fixed. */
  replacedById: string | null;
  replacedAt: string | null;
  /** True when this entry stands in for an older one. */
  fixesAnother: boolean;
}

export interface ExpenseView {
  id: string;
  kind: ExpenseKind;
  name: string;
  amountCents: number;
  /** YYYY-MM-DD */
  spentOn: string;
  receiptFileId: string | null;
}

export interface JobDetail {
  id: string;
  quoteId: string;
  /** The quote version the job is measured against: the first approved one, or the newest approved change. */
  versionNo: number;
  title: string;
  customerName: string | null;
  status: JobStatus;
  priceCents: number;
  depositCents: number;
  depositReceivedAt: string | null;
  depositNote: string | null;
  /** The shop's own payment link, if it set one. Benchbook never takes the money. */
  paymentLink: string | null;
  createdAt: string;
  stages: JobStageView[];
  /** Newest first. Replaced entries are included and marked. */
  entries: TimeEntryView[];
  /** Newest day first. */
  expenses: ExpenseView[];
  totals: {
    quotedMinutes: number;
    loggedMinutes: number;
    materialsCents: number;
    extrasCents: number;
  };
  /**
   * Quoted against actual so far, worked by the engine. Null once the job is closed
   * (read `closeout`) or cancelled.
   */
  progress: JobNumbers | null;
  /** The frozen close-out of a closed job, else null. */
  closeout: CloseoutView | null;
  /** Changes to the job on record, newest first. At most one is open (a draft or sent). */
  changeOrders: ChangeOrderView[];
}

export interface JobListItem {
  id: string;
  title: string;
  customerName: string | null;
  status: JobStatus;
  priceCents: number;
  loggedMinutes: number;
  updatedAt: string;
  /** The stage keys time can be logged on, in order. The timer page keeps them on the phone. */
  stages: string[];
}

/** The Jobs list, grouped. `readyToWork` are jobs made but with no time logged yet. */
export interface JobList {
  inProgress: JobListItem[];
  readyToWork: JobListItem[];
  done: JobListItem[];
  closed: JobListItem[];
  cancelled: JobListItem[];
}

/** An approved quote that has no job yet. */
export interface ReadyQuote {
  id: string;
  title: string;
  customerName: string | null;
  priceCents: number;
  depositCents: number;
}

/**
 * The stages of a job, in order: the stages of the quote's kind of work, then
 * any stage quoted on the approved version that the kind does not have (in
 * the order quoted). A job whose quote has neither gets one stage, "Work".
 */
export function jobStageKeys(
  kindStages: readonly string[],
  labour: readonly { stage: string }[],
): string[] {
  const keys: string[] = [];
  for (const stage of [...kindStages, ...labour.map((l) => l.stage)]) {
    if (typeof stage === "string" && stage !== "" && !keys.includes(stage)) keys.push(stage);
  }
  return keys.length > 0 ? keys : [DEFAULT_STAGE];
}

/** Whole minutes quoted for each stage, added up over the version's labour lines. */
export function quotedMinutesByStage(
  labour: readonly { stage: string; minutes: number }[],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of labour) {
    out[line.stage] = (out[line.stage] ?? 0) + (Number.isFinite(line.minutes) ? line.minutes : 0);
  }
  for (const key of Object.keys(out)) out[key] = Math.round(out[key]!);
  return out;
}

export type StandingTone = "good" | "warn" | "neutral";

/** In plain words, how logged time stands against what the quote allowed. */
export function stageStanding(
  quotedMinutes: number,
  loggedMinutes: number,
): { text: string; tone: StandingTone } {
  if (quotedMinutes <= 0) {
    return { text: "Not in the quote", tone: loggedMinutes > 0 ? "warn" : "neutral" };
  }
  if (loggedMinutes > quotedMinutes) {
    return { text: `${formatMinutes(loggedMinutes - quotedMinutes)} over`, tone: "warn" };
  }
  if (loggedMinutes === quotedMinutes) return { text: "Right on the quote", tone: "good" };
  return { text: `${formatMinutes(quotedMinutes - loggedMinutes)} left`, tone: "good" };
}

/** "Mon" style day text for a YYYY-MM-DD, with no time zone shifting (it is a plain date). */
export function formatSpentOn(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(date);
}

/** Today as YYYY-MM-DD in a time zone, for the "day it was bought" box. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone,
    }).format(now);
    if (/^\d{4}-\d{2}-\d{2}$/.test(parts)) return parts;
  } catch {
    // Fall through to the plain version.
  }
  return now.toISOString().slice(0, 10);
}

/** True for a real calendar day written YYYY-MM-DD. */
export function isRealDay(day: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/** The file name a receipt is given when it is opened (never anything the phone sent). */
export const RECEIPT_FILE_NAME: Record<string, string> = {
  "image/jpeg": "receipt.jpg",
  "image/png": "receipt.png",
  "image/webp": "receipt.webp",
};
