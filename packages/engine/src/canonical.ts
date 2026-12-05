import { computeQuote, normaliseQuote, type QuoteInput } from "./quote";
import { formatScaled } from "./numbers";
import { ENGINE_VERSION } from "./working";

// A tiny canonical JSON: object keys sorted, no spaces, numbers already turned into
// their shortest exact decimal text (no exponent, no trailing zeros, no -0).
type Canon = string | { num: string } | null | Canon[] | { [key: string]: Canon };

function num(value: bigint, places: number): { num: string } {
  return { num: formatScaled(value, places).replace(/,/g, "") };
}

function write(v: Canon): string {
  if (v === null) return "null";
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(write).join(",") + "]";
  if ("num" in v && typeof v.num === "string" && Object.keys(v).length === 1) return v.num;
  const obj = v as { [key: string]: Canon };
  const keys = Object.keys(obj).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + write(obj[k] ?? null)).join(",") + "}";
}

/**
 * A stable text form of a quote input plus ENGINE_VERSION, for the server to hash as the
 * quote version's fingerprint. The input is checked first (an invalid quote throws the same
 * EngineError computeQuote would). Keys are sorted, numbers are written in their shortest
 * exact form (1.50 and 1.5 are the same, -0 is 0), a left-out wastePercent is written as 0 and
 * a left-out depositPercent as null, fields the engine does not use are dropped, and line
 * order is kept (it is part of the quote). Same input, same string, always.
 */
export function canonicalizeQuote(input: QuoteInput): string {
  // Every check computeQuote makes, including the limits on its results.
  computeQuote(input);
  const q = normaliseQuote(input);
  const doc: Canon = {
    engineVersion: ENGINE_VERSION,
    shopRateCents: num(q.rate, 0),
    materials: q.materials.map((m) => ({
      id: m.id,
      name: m.name,
      quantity: num(m.qty, 3),
      unit: m.unit,
      unitCostCents: num(m.unitCost, 0),
      wastePercent: num(m.waste, 2),
    })),
    labour: q.labour.map((l) => ({ id: l.id, stage: l.stage, minutes: num(l.minutes, 3) })),
    extras: q.extras.map((e) => ({ id: e.id, name: e.name, amountCents: num(e.amount, 0) })),
    marginPercent: num(q.margin, 2),
    finalRounding: q.rounding,
    depositPercent: q.deposit === null ? null : num(q.deposit, 2),
  };
  return write(doc);
}
