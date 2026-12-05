import type {
  CustomerSource,
  FinalRounding,
  LostReason,
  OverReason,
  QuoteInput,
  QuoteResult,
  Unit,
} from "@benchbook/engine";

/** Everything the owner types is kept as text until the engine reads it. */
export interface RateInputs {
  overheadMonthly: string;
  payYear: string;
  helperYear: string;
  weeks: string;
  hours: string;
  billable: string;
}

export type ShopMode = "none" | "real" | "sample";

export interface Shop {
  mode: ShopMode;
  rate: RateInputs;
  kinds: string[];
  stages: string[];
  updatedAt: string;
}

export interface MaterialDraft {
  id: string;
  name: string;
  qty: string;
  unit: Unit;
  cost: string;
  waste: string;
}
export interface LabourDraft {
  id: string;
  stage: string;
  hours: string;
  minutes: string;
}
export interface ExtraDraft {
  id: string;
  name: string;
  amount: string;
}
export interface QuoteDraft {
  materials: MaterialDraft[];
  labour: LabourDraft[];
  extras: ExtraDraft[];
  margin: string;
  rounding: FinalRounding;
  deposit: string;
  /** Lines the customer sees under "What is included". */
  includes: string;
  /** True once "what your past jobs taught you" has been applied to this draft. */
  taught: boolean;
  /** Plain words about what that changed. */
  taughtNote: string;
}

export interface QuoteVersion {
  n: number;
  lockedAt: string;
  input: QuoteInput;
  result: QuoteResult;
  /** The engine's canonical text for the input. */
  canonical: string;
  /** SHA-256 of the canonical text, in hex. */
  fingerprint: string;
  engineVersion: string;
  /** The cleaned copy the customer sees. No costs, hours, rate or margin. */
  customer: { jobName: string; description: string; included: string[] };
}

export interface Quote {
  id: string;
  jobName: string;
  kind: string;
  description: string;
  draft: QuoteDraft | null;
  versions: QuoteVersion[];
  approvedAt: string | null;
  approvedVersion: number | null;
  jobId: string | null;
  /** When the customer said no. Absent or null while the quote is not lost. */
  lostAt?: string | null;
  /** Why they said no, if the maker chose a reason. Only with lostAt. */
  lostReason?: LostReason | null;
  /** Where the customer came from, if the maker said. */
  customerSource?: CustomerSource | null;
  createdAt: string;
  updatedAt: string;
}

export interface TimeEntry {
  id: string;
  stage: string;
  seconds: number;
  /** yyyy-mm-dd */
  date: string;
  note: string;
  source: "timer" | "hand";
  /** When it was saved. */
  at: string;
}
export interface Expense {
  id: string;
  what: string;
  cents: number;
  type: "materials" | "other";
  date: string;
  at: string;
}
export interface DepositIn {
  id: string;
  cents: number;
  date: string;
  at: string;
}
export interface Closeout {
  priceCents: number;
  feePercent: number;
  closedAt: string;
  /** Why the job ran over, if it did and the maker chose a reason. */
  overReason?: OverReason | null;
  /** The shop's overhead and pay an hour when the job was closed. */
  rate: { overheadPerHourCents: number; payPerHourCents: number };
}

export interface Job {
  id: string;
  quoteId: string | null;
  versionN: number | null;
  name: string;
  kind: string;
  startedAt: string;
  status: "open" | "closed";
  /** Quoted minutes by stage, as the engine returned them. */
  quotedStages: { stage: string; minutes: number }[];
  quotedMaterialsCents: number;
  quotedExtrasCents: number;
  quotedPriceCents: number;
  depositDueCents: number | null;
  entries: TimeEntry[];
  expenses: Expense[];
  deposits: DepositIn[];
  closeout: Closeout | null;
  updatedAt: string;
}

export interface Timer {
  jobId: string;
  stage: string;
  startedAt: string;
}

export interface Misc {
  timer: Timer | null;
  /** kind -> stage -> multiplier the owner accepted */
  accepted: Record<string, Record<string, number>>;
  /** kind -> stage -> number of jobs when it was dismissed */
  dismissed: Record<string, Record<string, number>>;
  updatedAt: string;
}

export interface AppState {
  shop: Shop;
  misc: Misc;
  quotes: Record<string, Quote>;
  jobs: Record<string, Job>;
  /** "q:<id>" or "j:<id>" -> when it was deleted */
  deleted: Record<string, string>;
}

/** Keys of the documents we sync: "shop", "misc", "q:<id>", "j:<id>". */
export type DocKey = string;

export const ENV_EPOCH = "1970-01-01T00:00:00.000Z";
