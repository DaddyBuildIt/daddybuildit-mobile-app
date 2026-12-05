import { EngineError } from "./errors";
import {
  centsText,
  ceilDiv,
  checkUniqueIds,
  formatRatio,
  formatScaled,
  MAX_INPUT_CENTS,
  percentOf,
  percentText,
  PERCENT_PLACES,
  QUANTITY_PLACES,
  readCents,
  readDecimal,
  requireArray,
  requireId,
  requireObject,
  requireStage,
  requireString,
  roundDiv,
  scaledToNumber,
  toSafe,
} from "./numbers";
import { readMarginPercent } from "./margin";
import { isUnit, unitInfo, type Unit } from "./units";
import { ENGINE_VERSION, step, type Working } from "./working";

export type FinalRounding = "none" | "dollar" | "five_dollars";
export const FINAL_ROUNDINGS: readonly FinalRounding[] = Object.freeze([
  "none",
  "dollar",
  "five_dollars",
]);

export interface MaterialLine {
  id: string;
  name: string;
  /** Zero or more, up to 3 decimal places, at most 1,000,000. */
  quantity: number;
  unit: Unit;
  /** Cost of one unit, whole cents. */
  unitCostCents: number;
  /** Extra bought to cover offcuts and mistakes: 0 to 1,000, up to 2 places. Optional, 0 when left out. */
  wastePercent?: number;
}

export interface LabourLine {
  id: string;
  /** A stage key chosen by the shop, for example "milling" or "finish". Never blank. */
  stage: string;
  /** Zero or more, up to 3 decimal places, at most 10,000,000. */
  minutes: number;
}

export interface ExtraLine {
  id: string;
  /** "Delivery", "Hardware", "Finish supplies". */
  name: string;
  amountCents: number;
}

export interface QuoteInput {
  shopRateCents: number;
  materials: MaterialLine[];
  labour: LabourLine[];
  extras: ExtraLine[];
  /** At least 0 and under 100, up to 2 decimal places. */
  marginPercent: number;
  finalRounding: FinalRounding;
  /** 0 to 100, up to 2 places. Optional; null or left out means no deposit. */
  depositPercent?: number | null;
}

export interface MaterialLineResult {
  id: string;
  name: string;
  quantity: number;
  unit: Unit;
  unitCostCents: number;
  wastePercent: number;
  /** quantity x unit cost x (1 + waste / 100), rounded half up to the cent. */
  totalCents: number;
}

export interface LabourLineResult {
  id: string;
  stage: string;
  minutes: number;
  /** minutes / 60 x shop rate, rounded half up to the cent. */
  totalCents: number;
}

export interface ExtraLineResult {
  id: string;
  name: string;
  totalCents: number;
}

export interface StageTotal {
  stage: string;
  /** All labour minutes for this stage (exact sum of its lines). */
  minutes: number;
  /** Sum of this stage's labour line totals. */
  totalCents: number;
}

export interface QuoteResult {
  engineVersion: string;
  materials: MaterialLineResult[];
  labour: LabourLineResult[];
  extras: ExtraLineResult[];
  /** Labour grouped by stage, in the order each stage first appears. */
  labourByStage: StageTotal[];
  labourMinutes: number;
  materialsSubtotalCents: number;
  labourSubtotalCents: number;
  extrasSubtotalCents: number;
  /** materials + labour + extras. */
  costCents: number;
  marginPercent: number;
  /** cost / (1 - margin / 100), rounded half up to the cent. */
  priceBeforeRoundingCents: number;
  finalRounding: FinalRounding;
  /** priceCents - priceBeforeRoundingCents (0 with "none"). Never below 0. */
  roundingCents: number;
  /** The price to charge, after the final rounding. */
  priceCents: number;
  /** priceCents - costCents. */
  profitCents: number;
  /** profit / price x 100 after rounding, 2 places, half up. Null when the price is 0. */
  trueMarginPercent: number | null;
  /** profit / cost x 100 after rounding, 2 places, half up. Null when the cost is 0. */
  trueMarkupPercent: number | null;
  depositPercent: number | null;
  /** price x deposit / 100, rounded half up. Null with no deposit. */
  depositCents: number | null;
  /** priceCents - depositCents. Null with no deposit. */
  balanceCents: number | null;
  working: Working;
}

/** A quote input checked and turned into exact scaled numbers. */
export interface NormalQuote {
  rate: bigint;
  materials: {
    id: string;
    name: string;
    qty: bigint;
    unit: Unit;
    unitCost: bigint;
    waste: bigint;
  }[];
  labour: { id: string; stage: string; minutes: bigint }[];
  extras: { id: string; name: string; amount: bigint }[];
  margin: bigint;
  rounding: FinalRounding;
  deposit: bigint | null;
}

const MAX_QUANTITY = 1_000_000;
const MAX_MINUTES = 10_000_000;
const MAX_WASTE = 1_000;

export function normaliseQuote(input: QuoteInput): NormalQuote {
  const o = requireObject(input, "input");
  const rate = readCents(o.shopRateCents, "shopRateCents");
  const materials = requireArray(o.materials, "materials").map((raw, i) => {
    const f = `materials[${i}]`;
    const l = requireObject(raw, f);
    if (!isUnit(l.unit)) {
      throw new EngineError(
        "INVALID_UNIT",
        `${f}.unit "${String(l.unit)}" is not a unit the engine knows.`,
        `${f}.unit`,
      );
    }
    return {
      id: requireId(l.id, `${f}.id`),
      name: requireString(l.name, `${f}.name`),
      qty: readDecimal(l.quantity, `${f}.quantity`, QUANTITY_PLACES, MAX_QUANTITY),
      unit: l.unit,
      unitCost: readCents(l.unitCostCents, `${f}.unitCostCents`),
      waste:
        l.wastePercent === undefined || l.wastePercent === null
          ? 0n
          : readDecimal(l.wastePercent, `${f}.wastePercent`, PERCENT_PLACES, MAX_WASTE),
    };
  });
  const labour = requireArray(o.labour, "labour").map((raw, i) => {
    const f = `labour[${i}]`;
    const l = requireObject(raw, f);
    return {
      id: requireId(l.id, `${f}.id`),
      stage: requireStage(l.stage, `${f}.stage`),
      minutes: readDecimal(l.minutes, `${f}.minutes`, QUANTITY_PLACES, MAX_MINUTES),
    };
  });
  const extras = requireArray(o.extras, "extras").map((raw, i) => {
    const f = `extras[${i}]`;
    const l = requireObject(raw, f);
    return {
      id: requireId(l.id, `${f}.id`),
      name: requireString(l.name, `${f}.name`),
      amount: readCents(l.amountCents, `${f}.amountCents`),
    };
  });
  checkUniqueIds(
    materials.map((l) => l.id),
    "materials",
  );
  checkUniqueIds(
    labour.map((l) => l.id),
    "labour",
  );
  checkUniqueIds(
    extras.map((l) => l.id),
    "extras",
  );
  const margin = readMarginPercent(o.marginPercent, "marginPercent");
  if (!(FINAL_ROUNDINGS as readonly unknown[]).includes(o.finalRounding)) {
    throw new EngineError(
      "INVALID_ROUNDING",
      'The final rounding must be "none", "dollar" or "five_dollars".',
      "finalRounding",
    );
  }
  const deposit =
    o.depositPercent === undefined || o.depositPercent === null
      ? null
      : readDecimal(o.depositPercent, "depositPercent", PERCENT_PLACES, 100);
  return {
    rate,
    materials,
    labour,
    extras,
    margin,
    rounding: o.finalRounding as FinalRounding,
    deposit,
  };
}

const STEP_CENTS: Record<FinalRounding, bigint> = { none: 0n, dollar: 100n, five_dollars: 500n };
const STEP_WORDS: Record<FinalRounding, string> = { none: "", dollar: "$1", five_dollars: "$5" };

function quantityText(qty: bigint, unit: Unit): string {
  const info = unitInfo(unit);
  const text = formatScaled(qty, 3);
  if (unit === "each") return text;
  return `${text} ${qty === 1000n ? info.label : info.pluralLabel}`;
}

function minutesText(minutes: bigint): string {
  return `${formatScaled(minutes, 3)} ${minutes === 1000n ? "minute" : "minutes"}`;
}

function sumText(values: bigint[]): string {
  return values.length ? values.map(centsText).join(" + ") : "nothing entered";
}

export function computeQuote(input: QuoteInput): QuoteResult {
  const q = normaliseQuote(input);
  const working: Working = [];

  // Material line: quantity (thousandths) x unit cost x (10,000 + waste hundredths) / (1,000 x 10,000).
  const materials = q.materials.map((m) => {
    const total = roundDiv(m.qty * m.unitCost * (10000n + m.waste), 10_000_000n);
    const wasteText = m.waste > 0n ? ` x (1 + ${percentText(m.waste)} waste)` : "";
    const each = m.unit === "each" ? "" : " a unit";
    working.push(
      step(
        `${m.name || "Material"} (material)`,
        `${quantityText(m.qty, m.unit)} x ${centsText(m.unitCost)}${each}${wasteText}`,
        centsText(total),
      ),
    );
    return { m, total };
  });

  // Labour line: minutes (thousandths) x rate / (60 x 1,000).
  const labour = q.labour.map((l) => {
    const total = roundDiv(l.minutes * q.rate, 60_000n);
    working.push(
      step(
        `${l.stage} (labour)`,
        `${minutesText(l.minutes)} / 60 x ${centsText(q.rate)} an hour`,
        centsText(total),
      ),
    );
    return { l, total };
  });

  const extras = q.extras.map((e) => {
    working.push(step(`${e.name || "Extra"} (extra)`, centsText(e.amount), centsText(e.amount)));
    return { e, total: e.amount };
  });

  const matSub = materials.reduce((a, x) => a + x.total, 0n);
  const labSub = labour.reduce((a, x) => a + x.total, 0n);
  const extSub = extras.reduce((a, x) => a + x.total, 0n);
  const cost = matSub + labSub + extSub;
  working.push(step("Materials", sumText(materials.map((x) => x.total)), centsText(matSub)));
  working.push(step("Labour", sumText(labour.map((x) => x.total)), centsText(labSub)));
  working.push(step("Extras", sumText(extras.map((x) => x.total)), centsText(extSub)));
  working.push(
    step(
      "Job cost",
      `${centsText(matSub)} materials + ${centsText(labSub)} labour + ${centsText(extSub)} extras`,
      centsText(cost),
    ),
  );

  // Price: cost / (1 - margin / 100) = cost x 10,000 / (10,000 - margin hundredths).
  const priceNum = cost * 10000n;
  const priceDen = 10000n - q.margin;
  const before = roundDiv(priceNum, priceDen);
  working.push(
    step(
      `Price at ${percentText(q.margin)} margin`,
      `${centsText(cost)} / (1 - ${formatScaled(q.margin, 4)})`,
      centsText(before),
    ),
  );

  // Final rounding: up to the next step at or above the exact price, so the true
  // margin is never below the margin asked for. Never below the price before rounding.
  let price = before;
  if (q.rounding !== "none") {
    const stepCents = STEP_CENTS[q.rounding];
    price = ceilDiv(priceNum, priceDen * stepCents) * stepCents;
    const fromCents = ceilDiv(before, stepCents) * stepCents;
    const words = STEP_WORDS[q.rounding];
    if (price === fromCents) {
      working.push(
        step(
          `Rounded up to the next ${words}`,
          `${centsText(before)} up to the next ${words}`,
          centsText(price),
        ),
      );
    } else {
      // Only when the price before rounding was rounded down onto a step by under half a cent.
      working.push(
        step(
          `Rounded up to the next ${words}`,
          `the exact price is a fraction of a cent above ${centsText(before)}, so it goes up to the next ${words} to keep the full margin`,
          centsText(price),
        ),
      );
    }
  }
  const profit = price - cost;
  const roundingCents = price - before;
  working.push(
    step("Profit", `${centsText(price)} price - ${centsText(cost)} cost`, centsText(profit)),
  );
  const trueMargin = percentOf(profit, price, "margin");
  const trueMarkup = percentOf(profit, cost, "markup");
  working.push(
    step(
      "Margin (profit as a share of the price)",
      `${centsText(profit)} / ${centsText(price)}`,
      trueMargin === null ? "none, the price is $0.00" : `${formatRatio(profit * 100n, price, 2)}%`,
    ),
  );
  working.push(
    step(
      "Markup (profit as a share of the cost)",
      `${centsText(profit)} / ${centsText(cost)}`,
      trueMarkup === null ? "none, the cost is $0.00" : `${formatRatio(profit * 100n, cost, 2)}%`,
    ),
  );

  let deposit: bigint | null = null;
  if (q.deposit !== null) {
    deposit = roundDiv(price * q.deposit, 10000n);
    working.push(
      step("Deposit", `${percentText(q.deposit)} of ${centsText(price)}`, centsText(deposit)),
    );
    working.push(
      step(
        "Balance due later",
        `${centsText(price)} - ${centsText(deposit)} deposit`,
        centsText(price - deposit),
      ),
    );
  }

  const stageMap = new Map<string, { minutes: bigint; total: bigint }>();
  for (const { l, total } of labour) {
    const s = stageMap.get(l.stage) ?? { minutes: 0n, total: 0n };
    s.minutes += l.minutes;
    s.total += total;
    stageMap.set(l.stage, s);
  }

  const result: QuoteResult = {
    engineVersion: ENGINE_VERSION,
    materials: materials.map(({ m, total }) => ({
      id: m.id,
      name: m.name,
      quantity: scaledToNumber(m.qty, 3, "quantity"),
      unit: m.unit,
      unitCostCents: toSafe(m.unitCost, "unit cost"),
      wastePercent: scaledToNumber(m.waste, 2, "waste"),
      totalCents: toSafe(total, `material line ${m.id}`),
    })),
    labour: labour.map(({ l, total }) => ({
      id: l.id,
      stage: l.stage,
      minutes: scaledToNumber(l.minutes, 3, "minutes"),
      totalCents: toSafe(total, `labour line ${l.id}`),
    })),
    extras: extras.map(({ e, total }) => ({
      id: e.id,
      name: e.name,
      totalCents: toSafe(total, "extra"),
    })),
    labourByStage: [...stageMap].map(([stage, s]) => ({
      stage,
      minutes: scaledToNumber(s.minutes, 3, "minutes"),
      totalCents: toSafe(s.total, "stage total"),
    })),
    labourMinutes: scaledToNumber(
      labour.reduce((a, x) => a + x.l.minutes, 0n),
      3,
      "minutes",
    ),
    materialsSubtotalCents: toSafe(matSub, "materials"),
    labourSubtotalCents: toSafe(labSub, "labour"),
    extrasSubtotalCents: toSafe(extSub, "extras"),
    costCents: toSafe(cost, "job cost"),
    marginPercent: scaledToNumber(q.margin, 2, "margin"),
    priceBeforeRoundingCents: toSafe(before, "price"),
    finalRounding: q.rounding,
    roundingCents: toSafe(roundingCents, "rounding"),
    priceCents: toSafe(price, "price"),
    profitCents: toSafe(profit, "profit"),
    trueMarginPercent: trueMargin,
    trueMarkupPercent: trueMarkup,
    depositPercent: q.deposit === null ? null : scaledToNumber(q.deposit, 2, "deposit"),
    depositCents: deposit === null ? null : toSafe(deposit, "deposit"),
    balanceCents: deposit === null ? null : toSafe(price - deposit, "balance"),
    working,
  };
  // The close-out and the job check take a price up to MAX_INPUT_CENTS, so a quote that can
  // be made can always be closed out.
  if (price > BigInt(MAX_INPUT_CENTS)) {
    throw new EngineError(
      "MONEY_TOO_LARGE",
      `This quote comes to ${centsText(price)}, more than the $1,000,000,000.00 limit for a price. Check the quantities and costs.`,
      "price",
    );
  }
  return result;
}
