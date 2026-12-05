// Glue between what the owner types and the pricing engine. Every money number
// comes from @benchbook/engine. The only sums done here are plain additions of
// whole cents the owner logged (expenses) and of whole seconds of logged time.
import {
  EngineError,
  applyMultipliers,
  canonicalizeQuote,
  computeCloseout,
  computeJobCheck,
  computeQuote,
  computeShopRate,
  formatCents,
  parseMoneyToCents,
  suggestMultipliers,
  ENGINE_VERSION,
  type ClosedJob,
  type CloseoutResult,
  type JobCheckResult,
  type QuoteInput,
  type QuoteResult,
  type ShopRateInput,
  type ShopRateResult,
  type SuggestResult,
} from "@benchbook/engine";
import type { AppState, Job, QuoteDraft, QuoteVersion, RateInputs, Quote } from "./types";
import { secondsToHours, secondsToMinutes } from "./util";

export { EngineError, ENGINE_VERSION, formatCents };

/** A plain message for anything that goes wrong, never a code or a stack. */
export function plainError(e: unknown): { message: string; field: string | undefined } {
  if (e instanceof EngineError) return { message: e.message, field: e.field };
  return {
    message: "Something did not add up. Check the numbers and try again.",
    field: undefined,
  };
}

export function num(text: string, field: string, blank?: number): number {
  const t = text.trim();
  if (t === "") {
    if (blank !== undefined) return blank;
    throw new EngineError("MISSING_FIELD", "Type a number here.", field);
  }
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(t)) {
    throw new EngineError("NOT_A_NUMBER", "Use digits only, like 12 or 12.5.", field);
  }
  return Number(t);
}

export function whole(text: string, field: string): number {
  const t = text.trim();
  if (t === "") return 0;
  if (!/^\d+$/.test(t)) {
    throw new EngineError("INVALID_INPUT", "Use whole numbers for hours and minutes.", field);
  }
  return Number(t);
}

export function money(text: string, field: string, blank?: number): number {
  if (text.trim() === "" && blank !== undefined) return blank;
  try {
    return parseMoneyToCents(text);
  } catch (e) {
    if (e instanceof EngineError) {
      const message = e.code === "EMPTY_TEXT" ? "Type an amount here." : e.message;
      throw new EngineError(e.code, message, field);
    }
    throw e;
  }
}

/** The engine's input for the shop rate, from what the owner typed. */
export function rateInputOf(r: RateInputs): ShopRateInput {
  return {
    overheadLines: [
      {
        id: "overhead",
        name: "Overhead",
        monthlyCents: money(r.overheadMonthly, "overheadMonthly", 0),
      },
    ],
    payWantedYearCents: money(r.payYear, "payYear"),
    helperWagesYearCents: money(r.helperYear, "helperYear", 0),
    weeksPerYear: num(r.weeks, "weeks"),
    hoursPerWeek: num(r.hours, "hours"),
    billablePercent: num(r.billable, "billable"),
  };
}

export function computeRate(r: RateInputs): ShopRateResult {
  return computeShopRate(rateInputOf(r));
}

/** The shop rate if the numbers work, or null. */
export function tryRate(r: RateInputs): ShopRateResult | null {
  try {
    return computeRate(r);
  } catch {
    return null;
  }
}

export function draftToInput(draft: QuoteDraft, shopRateCents: number): QuoteInput {
  return {
    shopRateCents,
    materials: draft.materials.map((m, i) => ({
      id: m.id,
      name: m.name.trim() || `Material ${i + 1}`,
      quantity: num(m.qty, `materials[${i}].quantity`),
      unit: m.unit,
      unitCostCents: money(m.cost, `materials[${i}].unitCostCents`),
      wastePercent: num(m.waste, `materials[${i}].wastePercent`, 0),
    })),
    labour: draft.labour.map((l, i) => ({
      id: l.id,
      stage: l.stage.trim() || "Work",
      minutes: whole(l.hours, `labour[${i}].hours`) * 60 + whole(l.minutes, `labour[${i}].minutes`),
    })),
    extras: draft.extras.map((x, i) => ({
      id: x.id,
      name: x.name.trim() || `Extra ${i + 1}`,
      amountCents: money(x.amount, `extras[${i}].amountCents`),
    })),
    marginPercent: num(draft.margin, "marginPercent"),
    finalRounding: draft.rounding,
    depositPercent: draft.deposit.trim() === "" ? null : num(draft.deposit, "depositPercent"),
  };
}

export function quoteFromDraft(draft: QuoteDraft, shopRateCents: number) {
  const input = draftToInput(draft, shopRateCents);
  const result: QuoteResult = computeQuote(input);
  return { input, result };
}

export function dollarsText(cents: number): string {
  return formatCents(cents).replace(/[$,]/g, "");
}

export function minutesToHM(minutes: number): { hours: string; minutes: string } {
  const total = Math.round(minutes);
  return { hours: String(Math.floor(total / 60)), minutes: String(total % 60) };
}

/** Back from a locked version to a draft the owner can change (version 2 and on). */
export function draftFromVersion(v: QuoteVersion): QuoteDraft {
  return {
    materials: v.input.materials.map((m) => ({
      id: m.id,
      name: m.name,
      qty: String(m.quantity),
      unit: m.unit,
      cost: dollarsText(m.unitCostCents),
      waste: String(m.wastePercent ?? 0),
    })),
    labour: v.input.labour.map((l) => {
      const hm = minutesToHM(l.minutes);
      return { id: l.id, stage: l.stage, hours: hm.hours, minutes: hm.minutes };
    }),
    extras: v.input.extras.map((x) => ({
      id: x.id,
      name: x.name,
      amount: dollarsText(x.amountCents),
    })),
    margin: String(v.input.marginPercent),
    rounding: v.input.finalRounding,
    deposit: v.input.depositPercent == null ? "" : String(v.input.depositPercent),
    includes: v.customer.included.join("\n"),
    taught: false,
    taughtNote: "",
  };
}

export async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("no-crypto");
  const bytes = new TextEncoder().encode(text);
  const digest = await subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** The lines the customer may see: names only, never amounts. */
export function includedLines(draft: QuoteDraft): string[] {
  const typed = draft.includes
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (typed.length > 0) return typed.slice(0, 30);
  return draft.materials
    .map((m) => m.name.trim())
    .filter(Boolean)
    .slice(0, 30);
}

/** Freeze a version of a draft. Returns it, or throws a plain EngineError. */
export async function lockVersion(
  quote: Pick<Quote, "jobName" | "description" | "versions">,
  draft: QuoteDraft,
  shopRateCents: number,
  lockedAt: string,
): Promise<QuoteVersion> {
  const { input, result } = quoteFromDraft(draft, shopRateCents);
  const canonical = canonicalizeQuote(input);
  const fingerprint = await sha256Hex(canonical);
  return {
    n: quote.versions.length + 1,
    lockedAt,
    input,
    result,
    canonical,
    fingerprint,
    engineVersion: ENGINE_VERSION,
    customer: {
      jobName: quote.jobName.trim() || "Untitled job",
      description: quote.description.trim(),
      included: includedLines(draft),
    },
  };
}

// ---- time and expenses -----------------------------------------------------

export function sumCents(list: { cents: number }[]): number {
  return list.reduce((a, b) => a + b.cents, 0);
}

export function secondsByStage(job: Job): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of job.entries) out[e.stage] = (out[e.stage] ?? 0) + e.seconds;
  return out;
}

export function totalSeconds(job: Job): number {
  return job.entries.reduce((a, e) => a + e.seconds, 0);
}

export function minutesByStage(seconds: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [stage, s] of Object.entries(seconds)) out[stage] = secondsToMinutes(s);
  return out;
}

export function quotedMinutes(job: Job): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of job.quotedStages) out[s.stage] = s.minutes;
  return out;
}

export interface JobCloseoutView {
  closeout: CloseoutResult;
  check: JobCheckResult | null;
  checkMessage: string | null;
  materialsCents: number;
  otherCents: number;
  usedQuotedMaterials: boolean;
  usedQuotedOther: boolean;
  totalSeconds: number;
}

/** The close-out and the job check for a job at a price and card fee. */
export function computeJobCloseout(
  job: Job,
  priceCents: number,
  feePercent: number,
  rate: { overheadPerHourCents: number; payPerHourCents: number },
): JobCloseoutView {
  const loggedMaterials = job.expenses.filter((e) => e.type === "materials");
  const loggedOther = job.expenses.filter((e) => e.type === "other");
  const usedQuotedMaterials = loggedMaterials.length === 0;
  const usedQuotedOther = loggedOther.length === 0;
  const materialsCents = usedQuotedMaterials ? job.quotedMaterialsCents : sumCents(loggedMaterials);
  const otherCents = usedQuotedOther ? job.quotedExtrasCents : sumCents(loggedOther);
  const secs = totalSeconds(job);
  const closeout = computeCloseout({
    priceCents,
    quotedMinutesByStage: quotedMinutes(job),
    quotedMaterialsCents: job.quotedMaterialsCents,
    quotedExtrasCents: job.quotedExtrasCents,
    actualMinutesByStage: minutesByStage(secondsByStage(job)),
    actualMaterialsCents: materialsCents,
    actualExtrasCents: otherCents,
  });
  let check: JobCheckResult | null = null;
  let checkMessage: string | null = null;
  if (secs <= 0) {
    checkMessage = "Add the time you spent first. Without hours there is no pay an hour.";
  } else {
    try {
      check = computeJobCheck({
        priceCents,
        materialsCents,
        otherCostsCents: otherCents,
        cardFeePercent: feePercent,
        hours: secondsToHours(secs),
        shopRate: rate,
      });
    } catch (e) {
      checkMessage = plainError(e).message;
    }
  }
  return {
    closeout,
    check,
    checkMessage,
    materialsCents,
    otherCents,
    usedQuotedMaterials,
    usedQuotedOther,
    totalSeconds: secs,
  };
}

// ---- suggestions -----------------------------------------------------------

export function closedJobsOfKind(state: AppState, kind: string): ClosedJob[] {
  return Object.values(state.jobs)
    .filter((j) => j.status === "closed" && j.kind === kind && j.quotedStages.length > 0)
    .sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1))
    .map((j) => ({
      id: j.id,
      kind: j.kind,
      quotedMinutesByStage: quotedMinutes(j),
      actualMinutesByStage: minutesByStage(secondsByStage(j)),
    }));
}

export function suggestionsForKind(state: AppState, kind: string): SuggestResult | null {
  const jobs = closedJobsOfKind(state, kind);
  if (jobs.length < 3) return null;
  try {
    return suggestMultipliers(jobs, { kind });
  } catch {
    return null;
  }
}

export interface TaughtChange {
  stage: string;
  beforeMinutes: number;
  afterMinutes: number;
  multiplier: number;
}

/** Apply accepted multipliers to a draft's labour lines, through the engine. */
export function applyTaught(
  draft: QuoteDraft,
  accepted: Record<string, number>,
): { draft: QuoteDraft; changes: TaughtChange[] } {
  const lines = draft.labour.map((l, i) => ({
    id: l.id,
    stage: l.stage,
    minutes: whole(l.hours, `labour[${i}].hours`) * 60 + whole(l.minutes, `labour[${i}].minutes`),
  }));
  const applied = applyMultipliers(lines, accepted);
  const before: Record<string, number> = {};
  const after: Record<string, number> = {};
  lines.forEach((l, i) => {
    before[l.stage] = (before[l.stage] ?? 0) + l.minutes;
    after[l.stage] = (after[l.stage] ?? 0) + (applied[i]?.minutes ?? l.minutes);
  });
  const changes: TaughtChange[] = Object.keys(before)
    .filter((stage) => before[stage] !== after[stage])
    .map((stage) => ({
      stage,
      beforeMinutes: before[stage] ?? 0,
      afterMinutes: after[stage] ?? 0,
      multiplier: accepted[stage] ?? 1,
    }));
  const labour = draft.labour.map((l, i) => {
    const hm = minutesToHM(applied[i]?.minutes ?? 0);
    return { ...l, hours: hm.hours, minutes: hm.minutes };
  });
  return { draft: { ...draft, labour, taught: true }, changes };
}
