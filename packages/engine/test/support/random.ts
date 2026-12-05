// A small seeded random generator (mulberry32) so property checks repeat exactly.
import {
  UNIT_KEYS,
  type ClosedJob,
  type FinalRounding,
  type QuoteInput,
  type Unit,
} from "../../src/index";

export type Rng = () => number;

export function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A whole number from min to max, both included. */
export function int(rng: Rng, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

export function pick<T>(rng: Rng, list: readonly T[]): T {
  return list[int(rng, 0, list.length - 1)] as T;
}

/** A number with at most `places` decimal places, from min to max (built in integers, so no float noise). */
export function decimal(rng: Rng, max: number, places: number, min = 0): number {
  const p = int(rng, 0, places);
  const scale = 10 ** p;
  return int(rng, min * scale, max * scale) / scale;
}

export const STAGES = [
  "design",
  "milling",
  "joinery",
  "carving",
  "sanding",
  "finish",
  "install",
  "glue up",
];

export function randomQuote(rng: Rng): QuoteInput {
  const materials = Array.from({ length: int(rng, 0, 6) }, (_, i) => ({
    id: `m${i}`,
    name: `Material ${i}`,
    quantity: decimal(rng, int(rng, 0, 1) ? 50 : 2000, 3),
    unit: pick(rng, UNIT_KEYS) as Unit,
    unitCostCents: int(rng, 0, int(rng, 0, 1) ? 5000 : 500000),
    ...(int(rng, 0, 3) === 0 ? {} : { wastePercent: decimal(rng, 40, 2) }),
  }));
  const labour = Array.from({ length: int(rng, 0, 7) }, (_, i) => ({
    id: `l${i}`,
    stage: pick(rng, STAGES),
    minutes: decimal(rng, 2000, int(rng, 0, 1) ? 0 : 3),
  }));
  const extras = Array.from({ length: int(rng, 0, 3) }, (_, i) => ({
    id: `e${i}`,
    name: `Extra ${i}`,
    amountCents: int(rng, 0, 50000),
  }));
  const deposit = int(rng, 0, 2);
  const shopRateCents = int(rng, 0, 25000);
  const marginPercent = int(rng, 0, 4) === 0 ? 0 : int(rng, 0, 9999) / 100;
  // A price must stay at or under $1,000,000,000.00 (engine 1.0.1). Above a 90% margin the
  // price is over 10 times the cost, so keep the materials small there; every other draw is
  // as before. The largest cost is then about $81,000 (x 10,000 at 99.99%), and below 90%
  // about $84,000,000 (x 10).
  if (marginPercent > 90) {
    for (const m of materials) {
      m.quantity = Math.min(m.quantity, 50);
      m.unitCostCents = Math.min(m.unitCostCents, 5000);
    }
  }
  return {
    shopRateCents,
    materials,
    labour,
    extras,
    marginPercent,
    finalRounding: pick<FinalRounding>(rng, ["none", "dollar", "five_dollars"]),
    ...(deposit === 0 ? {} : { depositPercent: deposit === 1 ? null : decimal(rng, 100, 2) }),
  };
}

export function randomStageMinutes(rng: Rng): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of STAGES) if (rng() < 0.6) out[s] = decimal(rng, 1500, int(rng, 0, 1) ? 0 : 3);
  return out;
}

export function randomJobs(rng: Rng): ClosedJob[] {
  return Array.from({ length: int(rng, 0, 9) }, (_, i) => ({
    id: `job${i}`,
    kind: pick(rng, ["table", "cabinet"]),
    quotedMinutesByStage: randomStageMinutes(rng),
    actualMinutesByStage: randomStageMinutes(rng),
  }));
}

/** Every number in a result is finite, and every field named ...Cents is a safe whole number (or null). */
export function assertClean(value: unknown, path = "result"): void {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${path} is ${value}`);
    if (/Cents$/.test(path) && !Number.isSafeInteger(value))
      throw new Error(`${path} is not whole cents: ${value}`);
    if (Object.is(value, -0)) throw new Error(`${path} is -0`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertClean(v, `${path}[${i}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) assertClean(v, `${path}.${k}`);
  }
}

/** The same object with its keys in reverse order, all the way down. */
export function reverseKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map(reverseKeys) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).reverse())
      out[k] = reverseKeys((value as Record<string, unknown>)[k]);
    return out as T;
  }
  return value;
}
