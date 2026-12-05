// Checks the shape of saved data and of an export before the app trusts it.
// Anything that does not fit is refused with a plain reason.
import type {
  AppState,
  Closeout,
  DepositIn,
  Expense,
  Job,
  Misc,
  Quote,
  QuoteDraft,
  QuoteVersion,
  RateInputs,
  Shop,
  TimeEntry,
} from "./types";
import { isId, isRecord } from "./util";
import { isCustomerSource, isLostReason, isOverReason } from "./labels";

export class ShapeError extends Error {}

const MAX_TEXT = 4000;
const MAX_ITEMS = 500;

function fail(what: string): never {
  throw new ShapeError(what);
}

function text(v: unknown, what: string, max = MAX_TEXT): string {
  if (typeof v !== "string") fail(`${what} should be text.`);
  if (v.length > max) fail(`${what} is too long.`);
  return v;
}
function whole(v: unknown, what: string, min = 0, max = 1e12): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
    fail(`${what} should be a whole number.`);
  }
  return v;
}
function numberValue(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(`${what} should be a number.`);
  return v;
}
function list(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) fail(`${what} should be a list.`);
  if (v.length > MAX_ITEMS) fail(`${what} has too many items.`);
  return v;
}
function obj(v: unknown, what: string): Record<string, unknown> {
  if (!isRecord(v)) fail(`${what} is missing or in the wrong shape.`);
  return v;
}
function strings(v: unknown, what: string): string[] {
  return list(v, what).map((s) => text(s, what, 200));
}
function nullableText(v: unknown, what: string): string | null {
  return v === null || v === undefined ? null : text(v, what);
}

function rate(v: unknown): RateInputs {
  const r = obj(v, "The shop rate");
  const f = (k: keyof RateInputs) => text(r[k], `Shop rate ${k}`, 40);
  return {
    overheadMonthly: f("overheadMonthly"),
    payYear: f("payYear"),
    helperYear: f("helperYear"),
    weeks: f("weeks"),
    hours: f("hours"),
    billable: f("billable"),
  };
}

export function parseShop(v: unknown): Shop {
  const s = obj(v, "The shop");
  const mode = s.mode;
  if (mode !== "none" && mode !== "real" && mode !== "sample") fail("The shop mode is not known.");
  return {
    mode,
    rate: rate(s.rate),
    kinds: strings(s.kinds, "Kinds of job"),
    stages: strings(s.stages, "Stages"),
    updatedAt: text(s.updatedAt, "The shop time", 40),
  };
}

function multiplierMap(v: unknown, what: string): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const [kind, stages] of Object.entries(obj(v ?? {}, what))) {
    const inner: Record<string, number> = {};
    for (const [stage, n] of Object.entries(obj(stages, what))) inner[stage] = numberValue(n, what);
    out[kind] = inner;
  }
  return out;
}

export function parseMisc(v: unknown): Misc {
  const m = obj(v, "The saved timer and suggestions");
  let timer: Misc["timer"] = null;
  if (m.timer !== null && m.timer !== undefined) {
    const t = obj(m.timer, "The timer");
    if (!isId(t.jobId)) fail("The timer has a bad job.");
    timer = {
      jobId: t.jobId,
      stage: text(t.stage, "The timer stage", 200),
      startedAt: text(t.startedAt, "The timer start", 40),
    };
  }
  return {
    timer,
    accepted: multiplierMap(m.accepted, "Accepted suggestions"),
    dismissed: multiplierMap(m.dismissed, "Dismissed suggestions"),
    updatedAt: text(m.updatedAt, "The saved time", 40),
  };
}

function draft(v: unknown): QuoteDraft {
  const d = obj(v, "A quote draft");
  const rounding = d.rounding;
  if (rounding !== "none" && rounding !== "dollar" && rounding !== "five_dollars") {
    fail("A quote has an unknown rounding.");
  }
  return {
    materials: list(d.materials, "Materials").map((m) => {
      const x = obj(m, "A material line");
      return {
        id: text(x.id, "A line id", 80),
        name: text(x.name, "A material name", 200),
        qty: text(x.qty, "A quantity", 40),
        unit: text(x.unit, "A unit", 40) as QuoteDraft["materials"][number]["unit"],
        cost: text(x.cost, "A unit cost", 40),
        waste: text(x.waste, "A waste percent", 40),
      };
    }),
    labour: list(d.labour, "Labour").map((l) => {
      const x = obj(l, "A labour line");
      return {
        id: text(x.id, "A line id", 80),
        stage: text(x.stage, "A stage", 200),
        hours: text(x.hours, "Hours", 40),
        minutes: text(x.minutes, "Minutes", 40),
      };
    }),
    extras: list(d.extras, "Extras").map((e) => {
      const x = obj(e, "An extra");
      return {
        id: text(x.id, "A line id", 80),
        name: text(x.name, "An extra name", 200),
        amount: text(x.amount, "An extra amount", 40),
      };
    }),
    margin: text(d.margin, "The margin", 40),
    rounding,
    deposit: text(d.deposit, "The deposit", 40),
    includes: text(d.includes ?? "", "What is included"),
    taught: d.taught === true,
    taughtNote: text(d.taughtNote ?? "", "A note"),
  };
}

function version(v: unknown): QuoteVersion {
  const x = obj(v, "A quote version");
  const input = obj(x.input, "A version's numbers");
  const result = obj(x.result, "A version's result");
  const customer = obj(x.customer, "A version's customer copy");
  whole(result.priceCents, "A version's price");
  list(input.materials, "A version's materials");
  list(input.labour, "A version's labour");
  list(input.extras, "A version's extras");
  return {
    n: whole(x.n, "A version number", 1, 10000),
    lockedAt: text(x.lockedAt, "A lock time", 40),
    input: input as unknown as QuoteVersion["input"],
    result: result as unknown as QuoteVersion["result"],
    canonical: text(x.canonical, "A fingerprint text", 200_000),
    fingerprint: text(x.fingerprint, "A fingerprint", 100),
    engineVersion: text(x.engineVersion, "An engine version", 40),
    customer: {
      jobName: text(customer.jobName, "A job name", 200),
      description: text(customer.description, "A description"),
      included: strings(customer.included, "What is included"),
    },
  };
}

/** A code that must be on its list. Absent stays absent (older saves), null stays null. */
function code<T extends string>(
  v: unknown,
  ok: (x: unknown) => x is T,
  what: string,
): T | null | undefined {
  if (v === undefined || v === null) return v;
  if (!ok(v)) fail(`${what} is not one the app knows.`);
  return v;
}

/** Leaves out keys that were not in the saved data, so an older save reads back exactly as it was. */
function optional<T extends Record<string, unknown>>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

function quote(id: string, v: unknown): Quote {
  const q = obj(v, "A quote");
  if (q.id !== id || !isId(id)) fail("A quote has a bad id.");
  return {
    id,
    jobName: text(q.jobName, "A job name", 200),
    kind: text(q.kind, "A kind of job", 200),
    description: text(q.description ?? "", "A description"),
    draft: q.draft === null || q.draft === undefined ? null : draft(q.draft),
    versions: list(q.versions, "Versions").map(version),
    approvedAt: nullableText(q.approvedAt, "An approval time"),
    approvedVersion: q.approvedVersion == null ? null : whole(q.approvedVersion, "A version", 1),
    jobId: q.jobId == null ? null : isId(q.jobId) ? q.jobId : fail("A quote has a bad job id."),
    ...optional({
      lostAt: q.lostAt == null ? q.lostAt : text(q.lostAt, "A lost time", 40),
      lostReason: code(q.lostReason, isLostReason, "A reason a quote was lost"),
      customerSource: code(q.customerSource, isCustomerSource, "A customer source"),
    }),
    createdAt: text(q.createdAt, "A created time", 40),
    updatedAt: text(q.updatedAt, "An updated time", 40),
  };
}

function entry(v: unknown): TimeEntry {
  const e = obj(v, "A time entry");
  return {
    id: text(e.id, "An id", 80),
    stage: text(e.stage, "A stage", 200),
    seconds: whole(e.seconds, "Seconds", 0, 1e9),
    date: text(e.date, "A date", 20),
    note: text(e.note ?? "", "A note", 500),
    source: e.source === "timer" ? "timer" : "hand",
    at: text(e.at, "A saved time", 40),
  };
}
function expense(v: unknown): Expense {
  const e = obj(v, "An expense");
  return {
    id: text(e.id, "An id", 80),
    what: text(e.what, "An expense name", 200),
    cents: whole(e.cents, "An amount", 0, 1e11),
    type: e.type === "materials" ? "materials" : "other",
    date: text(e.date, "A date", 20),
    at: text(e.at, "A saved time", 40),
  };
}
function deposit(v: unknown): DepositIn {
  const e = obj(v, "A deposit");
  return {
    id: text(e.id, "An id", 80),
    cents: whole(e.cents, "An amount", 0, 1e11),
    date: text(e.date, "A date", 20),
    at: text(e.at, "A saved time", 40),
  };
}
function closeout(v: unknown): Closeout | null {
  if (v === null || v === undefined) return null;
  const c = obj(v, "A close-out");
  const r = obj(c.rate, "A close-out rate");
  return {
    priceCents: whole(c.priceCents, "A price", 0, 1e11),
    feePercent: numberValue(c.feePercent, "A fee"),
    closedAt: text(c.closedAt, "A closed time", 40),
    ...optional({ overReason: code(c.overReason, isOverReason, "A reason a job ran over") }),
    rate: {
      overheadPerHourCents: whole(r.overheadPerHourCents, "An overhead rate", -1e11, 1e11),
      payPerHourCents: whole(r.payPerHourCents, "A pay rate", -1e11, 1e11),
    },
  };
}

function job(id: string, v: unknown): Job {
  const j = obj(v, "A job");
  if (j.id !== id || !isId(id)) fail("A job has a bad id.");
  return {
    id,
    quoteId:
      j.quoteId == null ? null : isId(j.quoteId) ? j.quoteId : fail("A job has a bad quote id."),
    versionN: j.versionN == null ? null : whole(j.versionN, "A version", 1),
    name: text(j.name, "A job name", 200),
    kind: text(j.kind, "A kind of job", 200),
    startedAt: text(j.startedAt, "A start time", 40),
    status: j.status === "closed" ? "closed" : "open",
    quotedStages: list(j.quotedStages, "Quoted stages").map((s) => {
      const x = obj(s, "A quoted stage");
      return { stage: text(x.stage, "A stage", 200), minutes: numberValue(x.minutes, "Minutes") };
    }),
    quotedMaterialsCents: whole(j.quotedMaterialsCents, "Quoted materials", 0, 1e11),
    quotedExtrasCents: whole(j.quotedExtrasCents, "Quoted extras", 0, 1e11),
    quotedPriceCents: whole(j.quotedPriceCents, "Quoted price", 0, 1e11),
    depositDueCents:
      j.depositDueCents == null ? null : whole(j.depositDueCents, "Deposit", 0, 1e11),
    entries: list(j.entries, "Time entries").map(entry),
    expenses: list(j.expenses, "Expenses").map(expense),
    deposits: list(j.deposits, "Deposits").map(deposit),
    closeout: closeout(j.closeout),
    updatedAt: text(j.updatedAt, "An updated time", 40),
  };
}

export function parseQuote(v: unknown): Quote {
  const q = obj(v, "A quote");
  return quote(String(q.id), v);
}
export function parseJob(v: unknown): Job {
  const j = obj(v, "A job");
  return job(String(j.id), v);
}

/** Checks a whole saved or exported state. Throws ShapeError with a plain reason. */
export function parseState(v: unknown): AppState {
  const s = obj(v, "The data");
  const quotes: Record<string, Quote> = {};
  for (const [id, q] of Object.entries(obj(s.quotes ?? {}, "Quotes"))) quotes[id] = quote(id, q);
  const jobs: Record<string, Job> = {};
  for (const [id, j] of Object.entries(obj(s.jobs ?? {}, "Jobs"))) jobs[id] = job(id, j);
  if (Object.keys(quotes).length > MAX_ITEMS || Object.keys(jobs).length > MAX_ITEMS) {
    fail("There is too much data to load.");
  }
  const deleted: Record<string, string> = {};
  for (const [k, t] of Object.entries(obj(s.deleted ?? {}, "Deleted items"))) {
    if (/^[qj]:[a-z][a-z0-9]+$/.test(k)) deleted[k] = text(t, "A deleted time", 40);
  }
  return { shop: parseShop(s.shop), misc: parseMisc(s.misc), quotes, jobs, deleted };
}
