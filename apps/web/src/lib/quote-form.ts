import {
  applyMultipliers,
  computeQuote,
  isEngineError,
  parseMoneyToCents,
  type FinalRounding,
  type QuoteInput,
  type QuoteResult,
  type Unit,
} from "@benchbook/engine";
import { QUOTE_LIMITS, formatMinutes, type CustomerLine, type QuoteDetail } from "./quotes";

/**
 * The quote builder's form: what the maker is editing, the plain-words checks
 * on what was typed, and the engine call that gives the live price. No money
 * math happens here: money text goes through the engine's `parseMoneyToCents`
 * and every number comes from `computeQuote`.
 */

export interface MaterialRow {
  id: string;
  name: string;
  quantity: number;
  unit: Unit;
  unitCostCents: number;
  wastePercent: number;
}
export interface LabourRow {
  id: string;
  stage: string;
  /** Whole minutes. */
  minutes: number;
}
export interface ExtraRow {
  id: string;
  name: string;
  amountCents: number;
}
/** A "what you get" line while it is being typed: all text. */
export interface LineRow {
  key: string;
  description: string;
  quantity: string;
  unit: string;
}

export interface DraftForm {
  title: string;
  /** "" means none. */
  customerId: string;
  jobTypeId: string;
  materials: MaterialRow[];
  labour: LabourRow[];
  extras: ExtraRow[];
  /** Typed text, so a half-typed number is not thrown away. */
  margin: string;
  deposit: string;
  finalRounding: FinalRounding;
  lines: LineRow[];
}

export function newId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function formFromDetail(d: QuoteDetail): DraftForm {
  const input = d.version.input;
  return {
    title: d.title,
    customerId: d.customer?.id ?? "",
    jobTypeId: d.jobType?.id ?? "",
    materials: input.materials.map((m) => ({
      id: m.id,
      name: m.name,
      quantity: m.quantity,
      unit: m.unit,
      unitCostCents: m.unitCostCents,
      wastePercent: m.wastePercent ?? 0,
    })),
    labour: input.labour.map((l) => ({ id: l.id, stage: l.stage, minutes: l.minutes })),
    extras: input.extras.map((e) => ({ id: e.id, name: e.name, amountCents: e.amountCents })),
    margin: String(input.marginPercent),
    deposit: String(input.depositPercent ?? 0),
    finalRounding: input.finalRounding,
    lines: d.version.customerLines.map((l) => ({
      key: newId(),
      description: l.description,
      quantity: l.quantity === null ? "" : String(l.quantity),
      unit: l.unit ?? "",
    })),
  };
}

// ---------------------------------------------------------------------------
// Reading what was typed
// ---------------------------------------------------------------------------

/**
 * A plain number as typed: digits and at most one point. Returns the number or
 * a plain message. The text is digits, so `Number` reads exactly what was typed.
 */
export function readDecimal(
  text: string,
  options: { places: number; max: number; unit: string; allowPercentSign?: boolean },
): { value?: number; error?: string } {
  let t = text.trim();
  if (options.allowPercentSign && t.endsWith("%")) t = t.slice(0, -1).trim();
  if (t === "") return { error: "This is needed." };
  const m = /^(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || (m[1] === "" && !m[2])) return { error: "Use numbers only, like 30 or 37.5." };
  if ((m[2] ?? "").length > options.places) {
    return {
      error:
        options.places === 1
          ? "Use at most 1 decimal place."
          : `Use at most ${options.places} decimal places.`,
    };
  }
  const value = Number(t);
  if (!Number.isFinite(value) || value > options.max) {
    return { error: `This can be at most ${options.max.toLocaleString("en-US")} ${options.unit}.` };
  }
  return { value };
}

/** Money typed by a person, as cents, or a plain message. Blank is an error. */
export function readMoneyText(text: string): { cents?: number; error?: string } {
  try {
    const cents = parseMoneyToCents(text);
    if (cents > 100_000_000_000) return { error: "That is too large. Check the number." };
    return { cents };
  } catch (e) {
    const code = isEngineError(e) ? e.code : "";
    switch (code) {
      case "EMPTY_TEXT":
        return { error: "Type an amount. Use 0 if there is none." };
      case "NEGATIVE_MONEY":
        return { error: "This cannot be below zero." };
      case "TOO_MANY_DECIMALS":
        return { error: "Use at most 2 decimal places, like 12.50." };
      case "MONEY_TOO_LARGE":
        return { error: "That is too large. Check the number." };
      default:
        return { error: "Use numbers only, like 12 or $12.50." };
    }
  }
}

/** Hours and minutes typed in two boxes, as whole minutes, or a plain message for each box. */
export function readTime(
  hours: string,
  minutes: string,
): { total?: number; hoursError?: string; minutesError?: string } {
  const h = hours.trim() === "" ? "0" : hours.trim();
  const m = minutes.trim() === "" ? "0" : minutes.trim();
  let hoursError: string | undefined;
  let minutesError: string | undefined;
  if (!/^\d+$/.test(h)) hoursError = "Use whole hours, like 2.";
  else if (Number(h) > 100_000) hoursError = "That is more time than a quote can hold.";
  if (!/^\d+$/.test(m)) minutesError = "Use whole minutes, like 30.";
  else if (Number(m) > 59) minutesError = "Minutes go from 0 to 59. Use the hours box for more.";
  if (hoursError || minutesError) return { hoursError, minutesError };
  return { total: Number(h) * 60 + Number(m) };
}

export const splitMinutes = (total: number) => ({
  hours: Math.floor(total / 60),
  minutes: total % 60,
});

export interface MaterialFields {
  name: string;
  quantity: string;
  unit: Unit;
  cost: string;
  waste: string;
}
export type MaterialProblems = Partial<Record<keyof MaterialFields, string>>;

/** The material sheet's text as a line, or what is wrong, box by box. */
export function readMaterial(
  fields: MaterialFields,
  id: string,
): { row?: MaterialRow; problems: MaterialProblems } {
  const problems: MaterialProblems = {};
  const name = fields.name.trim();
  if (name === "") problems.name = "Give this material a name.";
  else if (name.length > QUOTE_LIMITS.name) {
    problems.name = `Keep the name to ${QUOTE_LIMITS.name} characters or fewer.`;
  }
  const quantity = readDecimal(fields.quantity, {
    places: 3,
    max: QUOTE_LIMITS.quantity,
    unit: "units",
  });
  if (quantity.error) problems.quantity = quantity.error;
  const cost = readMoneyText(fields.cost);
  if (cost.error) problems.cost = cost.error;
  const waste =
    fields.waste.trim() === ""
      ? { value: 0 }
      : readDecimal(fields.waste, {
          places: 2,
          max: QUOTE_LIMITS.wastePercent,
          unit: "percent",
          allowPercentSign: true,
        });
  if (waste.error) problems.waste = waste.error;
  if (Object.keys(problems).length > 0) return { problems };
  return {
    problems,
    row: {
      id,
      name,
      quantity: quantity.value!,
      unit: fields.unit,
      unitCostCents: cost.cents!,
      wastePercent: waste.value!,
    },
  };
}

export function readExtra(
  fields: { name: string; amount: string },
  id: string,
): { row?: ExtraRow; problems: { name?: string; amount?: string } } {
  const problems: { name?: string; amount?: string } = {};
  const name = fields.name.trim();
  if (name === "") problems.name = "Give this extra a name, like Delivery.";
  else if (name.length > QUOTE_LIMITS.name) {
    problems.name = `Keep the name to ${QUOTE_LIMITS.name} characters or fewer.`;
  }
  const amount = readMoneyText(fields.amount);
  if (amount.error) problems.amount = amount.error;
  if (Object.keys(problems).length > 0) return { problems };
  return { problems, row: { id, name, amountCents: amount.cents! } };
}

export type DraftProblem = "title" | "margin" | "deposit" | "general";
export type DraftProblems = Partial<Record<DraftProblem, string>>;

/** What the server's PUT takes, without the price the screen expects. */
export interface DraftPayload {
  title: string;
  customerId: string | null;
  jobTypeId: string | null;
  materials: MaterialRow[];
  labour: LabourRow[];
  extras: ExtraRow[];
  marginPercent: number;
  finalRounding: FinalRounding;
  depositPercent: number;
  customerLines: CustomerLine[];
}

export interface DraftReading {
  /** Set only when the whole form can be saved. */
  payload?: DraftPayload;
  input?: QuoteInput;
  /**
   * The engine's numbers. When the margin or deposit cannot be read yet, the lines
   * are still worked out (so each line's total shows) with a 0 margin and no
   * deposit, and `priceReady` is false: do not show that price.
   */
  result?: QuoteResult;
  priceReady: boolean;
  problems: DraftProblems;
  /** Problems with a "what you get" line, by its key. */
  lineProblems: Record<string, string>;
}

function work(input: QuoteInput): { result?: QuoteResult; error?: string } {
  try {
    return { result: computeQuote(input) };
  } catch (e) {
    if (isEngineError(e)) return { error: e.message };
    throw e;
  }
}

/**
 * Reads the form and runs the engine at the given shop rate: the live price.
 * `payload` is set only when the whole form can be saved.
 */
export function readDraft(form: DraftForm, shopRateCents: number): DraftReading {
  const problems: DraftProblems = {};
  const lineProblems: Record<string, string> = {};

  const title = form.title.trim();
  if (title === "") problems.title = "Give this quote a title.";
  else if (title.length > QUOTE_LIMITS.title) {
    problems.title = `Keep the title to ${QUOTE_LIMITS.title} characters or fewer.`;
  }

  const margin = readDecimal(form.margin, {
    places: 2,
    max: 100_000,
    unit: "percent",
    allowPercentSign: true,
  });
  if (margin.error) problems.margin = margin.error;
  else if (margin.value! >= 100) problems.margin = "The margin must be under 100%.";
  const deposit = readDecimal(form.deposit, {
    places: 2,
    max: 100,
    unit: "percent",
    allowPercentSign: true,
  });
  if (deposit.error) problems.deposit = deposit.error;

  const customerLines: CustomerLine[] = [];
  for (const row of form.lines) {
    const description = row.description.trim();
    const quantityText = row.quantity.trim();
    const unit = row.unit.trim();
    if (description === "" && quantityText === "" && unit === "") continue; // an empty row is ignored
    if (description === "") {
      lineProblems[row.key] = "Describe what the customer gets on this line.";
      continue;
    }
    if (description.length > 200) {
      lineProblems[row.key] = "Keep a line to 200 characters or fewer.";
      continue;
    }
    let quantity: number | null = null;
    if (quantityText !== "") {
      const q = readDecimal(quantityText, { places: 3, max: QUOTE_LIMITS.quantity, unit: "units" });
      if (q.error) {
        lineProblems[row.key] = q.error;
        continue;
      }
      quantity = q.value!;
    }
    if (unit.length > QUOTE_LIMITS.unit) {
      lineProblems[row.key] = `Keep the unit to ${QUOTE_LIMITS.unit} characters or fewer.`;
      continue;
    }
    customerLines.push({ description, quantity, unit: unit === "" ? null : unit });
  }
  if (customerLines.length > QUOTE_LIMITS.customerLines) {
    problems.general = `Your customer can see at most ${QUOTE_LIMITS.customerLines} lines.`;
  }

  const priceReady = !problems.margin && !problems.deposit;
  const input: QuoteInput = {
    shopRateCents,
    materials: form.materials.map((m) => ({ ...m })),
    labour: form.labour.map((l) => ({ ...l })),
    extras: form.extras.map((e) => ({ ...e })),
    marginPercent: priceReady ? margin.value! : 0,
    finalRounding: form.finalRounding,
    depositPercent: priceReady ? deposit.value! : 0,
  };
  const worked = work(input);
  if (worked.error) problems.general = worked.error;
  const result = worked.result;

  const ready =
    priceReady &&
    result &&
    Object.keys(problems).length === 0 &&
    Object.keys(lineProblems).length === 0;
  return {
    input,
    result,
    priceReady: priceReady && result !== undefined,
    problems,
    lineProblems,
    payload: ready
      ? {
          title,
          customerId: form.customerId || null,
          jobTypeId: form.jobTypeId || null,
          materials: input.materials as MaterialRow[],
          labour: input.labour as LabourRow[],
          extras: input.extras as ExtraRow[],
          marginPercent: margin.value!,
          finalRounding: form.finalRounding,
          depositPercent: deposit.value!,
          customerLines,
        }
      : undefined,
  };
}

/** The first thing wrong, in one sentence, for the "Not saved" reason. */
export function firstProblem(reading: DraftReading): string {
  const p = reading.problems;
  if (p.title) return p.title;
  if (p.margin) return `Margin: ${p.margin}`;
  if (p.deposit) return `Deposit: ${p.deposit}`;
  if (p.general) return p.general;
  const line = Object.values(reading.lineProblems)[0];
  return line ?? "Something needs a look.";
}

// ---------------------------------------------------------------------------
// "Use what your past jobs taught you"
// ---------------------------------------------------------------------------

export interface LessonChange {
  stage: string;
  fromMinutes: number;
  toMinutes: number;
}

/** The multipliers that apply to this quote: only stages the quote has. Others are ignored. */
export function lessonsFor(
  labour: readonly LabourRow[],
  multipliers: Record<string, number>,
): Record<string, number> {
  const stages = new Set(labour.map((l) => l.stage));
  const out: Record<string, number> = {};
  for (const [stage, value] of Object.entries(multipliers)) {
    if (stages.has(stage) && typeof value === "number" && Number.isFinite(value) && value >= 0) {
      out[stage] = value;
    }
  }
  return out;
}

/** Applies them with the engine's `applyMultipliers` and says what changed. Never done by itself. */
export function applyLessons(
  labour: readonly LabourRow[],
  multipliers: Record<string, number>,
): { labour: LabourRow[]; changes: LessonChange[] } {
  const usable = lessonsFor(labour, multipliers);
  if (Object.keys(usable).length === 0) return { labour: [...labour], changes: [] };
  let next: LabourRow[];
  try {
    next = applyMultipliers(
      labour.map((l) => ({ ...l })),
      usable,
    );
  } catch {
    return { labour: [...labour], changes: [] };
  }
  const changes: LessonChange[] = [];
  next.forEach((line, i) => {
    const before = labour[i]!;
    if (line.minutes !== before.minutes) {
      changes.push({ stage: line.stage, fromMinutes: before.minutes, toMinutes: line.minutes });
    }
  });
  return { labour: next, changes };
}

export const describeChange = (c: LessonChange) =>
  `${c.stage}: ${formatMinutes(c.fromMinutes)} became ${formatMinutes(c.toMinutes)}.`;
