import { EngineError } from "./errors";
import {
  centsText,
  formatRatio,
  formatScaled,
  percentOf,
  percentText,
  PERCENT_PLACES,
  readCents,
  readDecimal,
  roundDiv,
  scaledToNumber,
  toSafe,
} from "./numbers";
import { step, type Working } from "./working";

/** Largest markup percent accepted: 1,000,000%. */
export const MAX_MARKUP_PERCENT = 1_000_000;

export interface PriceResult {
  costCents: number;
  priceCents: number;
  /** price - cost. */
  profitCents: number;
  /** profit / price x 100, 2 places, half away from zero. Null when the price is 0. */
  marginPercent: number | null;
  /** profit / cost x 100, 2 places, half away from zero. Null when the cost is 0. */
  markupPercent: number | null;
  working: Working;
}

export function readMarginPercent(value: unknown, field: string): bigint {
  if (typeof value === "number" && Number.isFinite(value) && (value < 0 || value >= 100)) {
    throw new EngineError(
      "MARGIN_OUT_OF_RANGE",
      "The margin must be at least 0% and under 100%.",
      field,
    );
  }
  return readDecimal(value, field, PERCENT_PLACES, 100);
}

function readMarkup(value: unknown, field: string): bigint {
  return readDecimal(value, field, PERCENT_PLACES, MAX_MARKUP_PERCENT);
}

/** The margin that goes with a markup: markup / (100 + markup) x 100, 2 places, half up. 30 gives 23.08. */
export function marginFromMarkup(markupPercent: number): number {
  const m = readMarkup(markupPercent, "markupPercent");
  return scaledToNumber(roundDiv(m * 10000n, 10000n + m), 2, "margin");
}

/** The markup that goes with a margin: margin / (100 - margin) x 100, 2 places, half up. 30 gives 42.86. */
export function markupFromMargin(marginPercent: number): number {
  const g = readMarginPercent(marginPercent, "marginPercent");
  return scaledToNumber(roundDiv(g * 10000n, 10000n - g), 2, "markup");
}

function priceResult(cost: bigint, price: bigint, first: Working): PriceResult {
  const profit = price - cost;
  const marginPercent = percentOf(profit, price, "margin");
  const markupPercent = percentOf(profit, cost, "markup");
  const working: Working = [
    ...first,
    step("Profit", `${centsText(price)} price - ${centsText(cost)} cost`, centsText(profit)),
    step(
      "Margin (profit as a share of the price)",
      `${centsText(profit)} / ${centsText(price)}`,
      marginPercent === null
        ? "none, the price is $0.00"
        : `${formatRatio(profit * 100n, price, 2)}%`,
    ),
    step(
      "Markup (profit as a share of the cost)",
      `${centsText(profit)} / ${centsText(cost)}`,
      markupPercent === null
        ? "none, the cost is $0.00"
        : `${formatRatio(profit * 100n, cost, 2)}%`,
    ),
  ];
  return {
    costCents: toSafe(cost, "cost"),
    priceCents: toSafe(price, "price"),
    profitCents: toSafe(profit, "profit"),
    marginPercent,
    markupPercent,
    working,
  };
}

/** price = cost / (1 - margin / 100), rounded half up to the cent. */
export function priceFromCostAndMargin(costCents: number, marginPercent: number): PriceResult {
  const cost = readCents(costCents, "costCents");
  const g = readMarginPercent(marginPercent, "marginPercent");
  const price = roundDiv(cost * 10000n, 10000n - g);
  return priceResult(cost, price, [
    step(
      `Price at ${percentText(g)} margin`,
      `${centsText(cost)} / (1 - ${formatScaled(g, 4)})`,
      centsText(price),
    ),
  ]);
}

/** price = cost x (1 + markup / 100), rounded half up to the cent. */
export function priceFromCostAndMarkup(costCents: number, markupPercent: number): PriceResult {
  const cost = readCents(costCents, "costCents");
  const m = readMarkup(markupPercent, "markupPercent");
  const price = roundDiv(cost * (10000n + m), 10000n);
  return priceResult(cost, price, [
    step(
      `Price at ${percentText(m)} markup`,
      `${centsText(cost)} x (1 + ${formatScaled(m, 4)})`,
      centsText(price),
    ),
  ]);
}

/** Profit, margin and markup for a cost and a price you already have. */
export function marginAndMarkupFromPrice(costCents: number, priceCents: number): PriceResult {
  const cost = readCents(costCents, "costCents");
  const price = readCents(priceCents, "priceCents");
  return priceResult(cost, price, []);
}
