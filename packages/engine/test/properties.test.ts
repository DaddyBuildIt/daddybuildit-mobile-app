// Checks that hold for any input, over a few thousand seeded random cases each.
import { describe, expect, test } from "vitest";
import {
  applyMultipliers,
  canonicalizeQuote,
  computeCloseout,
  computeJobCheck,
  computeQuote,
  computeShopRate,
  formatCents,
  marginAndMarkupFromPrice,
  parseMoneyToCents,
  priceFromCostAndMargin,
  priceFromCostAndMarkup,
  suggestMultipliers,
} from "../src/index";
import {
  assertClean,
  decimal,
  int,
  randomJobs,
  randomQuote,
  randomStageMinutes,
  reverseKeys,
  seeded,
  type Rng,
} from "./support/random";

const CASES = 3000;

function eachCase(seed: number, fn: (rng: Rng, i: number) => void): void {
  const rng = seeded(seed);
  for (let i = 0; i < CASES; i++) fn(rng, i);
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

describe("quotes", () => {
  test("line totals add up to the subtotals, and the subtotals to the cost", () => {
    eachCase(1, (rng) => {
      const r = computeQuote(randomQuote(rng));
      expect(sum(r.materials.map((l) => l.totalCents))).toBe(r.materialsSubtotalCents);
      expect(sum(r.labour.map((l) => l.totalCents))).toBe(r.labourSubtotalCents);
      expect(sum(r.extras.map((l) => l.totalCents))).toBe(r.extrasSubtotalCents);
      expect(sum(r.labourByStage.map((s) => s.totalCents))).toBe(r.labourSubtotalCents);
      expect(r.materialsSubtotalCents + r.labourSubtotalCents + r.extrasSubtotalCents).toBe(
        r.costCents,
      );
      expect(r.costCents + r.profitCents).toBe(r.priceCents);
      expect(r.priceBeforeRoundingCents + r.roundingCents).toBe(r.priceCents);
      if (r.depositCents !== null)
        expect(r.depositCents + (r.balanceCents as number)).toBe(r.priceCents);
    });
  });

  test("the same input gives the same output and the same canonical string", () => {
    eachCase(2, (rng) => {
      const input = randomQuote(rng);
      const copy = reverseKeys(JSON.parse(JSON.stringify(input)));
      expect(computeQuote(copy)).toEqual(computeQuote(input));
      expect(canonicalizeQuote(copy)).toBe(canonicalizeQuote(input));
      expect(canonicalizeQuote(input)).toBe(canonicalizeQuote(input));
    });
  });

  test("the canonical string changes when the quote changes", () => {
    eachCase(3, (rng) => {
      const input = randomQuote(rng);
      const changed = { ...input, shopRateCents: input.shopRateCents + 1 };
      expect(canonicalizeQuote(changed)).not.toBe(canonicalizeQuote(input));
    });
  });

  test("the price is never below the cost at a positive margin, and rounding never lowers it", () => {
    eachCase(4, (rng) => {
      const r = computeQuote(randomQuote(rng));
      expect(r.priceCents).toBeGreaterThanOrEqual(r.costCents);
      expect(r.priceCents).toBeGreaterThanOrEqual(r.priceBeforeRoundingCents);
      if (r.marginPercent > 0 && r.costCents > 0) expect(r.profitCents).toBeGreaterThanOrEqual(0);
      const step =
        r.finalRounding === "dollar" ? 100 : r.finalRounding === "five_dollars" ? 500 : 0;
      if (step) {
        expect(r.priceCents % step).toBe(0);
        expect(r.roundingCents).toBeLessThan(step + 1);
      } else {
        expect(r.roundingCents).toBe(0);
      }
    });
  });

  test("the true margin after rounding up is never below the margin asked for", () => {
    let checked = 0;
    eachCase(5, (rng) => {
      const input = randomQuote(rng);
      if (input.finalRounding === "none")
        input.finalRounding = rng() < 0.5 ? "dollar" : "five_dollars";
      const r = computeQuote(input);
      if (r.priceCents === 0) return;
      checked++;
      // Exactly: profit / price >= margin / 100, i.e. profit x 10,000 >= margin hundredths x price.
      const marginHundredths = BigInt(Math.round(r.marginPercent * 100));
      expect(BigInt(r.profitCents) * 10000n >= marginHundredths * BigInt(r.priceCents)).toBe(true);
      expect(r.trueMarginPercent as number).toBeGreaterThanOrEqual(r.marginPercent);
    });
    expect(checked).toBeGreaterThan(CASES / 2);
  });

  test("applyMultipliers with every multiplier 1 changes nothing", () => {
    eachCase(6, (rng) => {
      const input = randomQuote(rng);
      const ones: Record<string, number> = {};
      for (const l of input.labour) ones[l.stage] = 1;
      expect(applyMultipliers(input.labour, ones)).toEqual(input.labour);
      expect(computeQuote({ ...input, labour: applyMultipliers(input.labour, ones) })).toEqual(
        computeQuote(input),
      );
    });
  });

  test("applyMultipliers gives whole minutes within half a minute of the exact product", () => {
    eachCase(7, (rng) => {
      const input = randomQuote(rng);
      const mults: Record<string, number> = {};
      for (const l of input.labour) mults[l.stage] = decimal(rng, 3, 3);
      const out = applyMultipliers(input.labour, mults);
      out.forEach((l, i) => {
        const before = input.labour[i]!;
        const m = mults[before.stage]!;
        if (m === 1) return;
        expect(Number.isInteger(l.minutes)).toBe(true);
        expect(Math.abs(l.minutes - before.minutes * m)).toBeLessThanOrEqual(0.5 + 1e-9);
      });
    });
  });
});

describe("no result is ever NaN, Infinity or a fraction of a cent", () => {
  test("quotes", () => {
    eachCase(8, (rng) => assertClean(computeQuote(randomQuote(rng))));
  });
  test("shop rates", () => {
    eachCase(9, (rng) => {
      const r = computeShopRate({
        overheadLines: Array.from({ length: int(rng, 0, 8) }, (_, i) => ({
          id: `o${i}`,
          name: `Line ${i}`,
          monthlyCents: int(rng, 0, 500000),
        })),
        payWantedYearCents: int(rng, 0, 20_000_000),
        helperWagesYearCents: int(rng, 0, 1) ? int(rng, 0, 10_000_000) : 0,
        weeksPerYear: decimal(rng, 52, 3, 1),
        hoursPerWeek: decimal(rng, 80, 3, 1),
        billablePercent: decimal(rng, 100, 2, 1),
      });
      assertClean(r);
      expect(r.overheadPerHourCents + r.helperWagesPerHourCents + r.payPerHourCents).toBe(
        r.rateCents,
      );
    });
  });
  test("close-outs", () => {
    eachCase(10, (rng) => {
      const r = computeCloseout({
        priceCents: int(rng, 0, 2_000_000),
        quotedMinutesByStage: randomStageMinutes(rng),
        quotedMaterialsCents: int(rng, 0, 500000),
        quotedExtrasCents: int(rng, 0, 50000),
        actualMinutesByStage: randomStageMinutes(rng),
        actualMaterialsCents: int(rng, 0, 500000),
        actualExtrasCents: int(rng, 0, 50000),
      });
      assertClean(r);
      const diff = r.stages.reduce((a, s) => a + Math.round(s.differenceMinutes * 1000), 0);
      expect(diff).toBe(Math.round(r.differenceMinutes * 1000));
    });
  });
  test("job checks", () => {
    eachCase(11, (rng) => {
      assertClean(
        computeJobCheck({
          priceCents: int(rng, 0, 2_000_000),
          materialsCents: int(rng, 0, 1_000_000),
          otherCostsCents: int(rng, 0, 100_000),
          cardFeePercent: decimal(rng, 100, 2),
          hours: decimal(rng, 200, 3, 1),
          ...(int(rng, 0, 1)
            ? {
                shopRate: {
                  overheadPerHourCents: int(rng, 0, 5000),
                  payPerHourCents: int(rng, 0, 9000),
                },
              }
            : {}),
        }),
      );
    });
  });
  test("suggestions stay inside the limits and name enough jobs", () => {
    eachCase(12, (rng) => {
      const minJobs = int(rng, 1, 4);
      const r = suggestMultipliers(randomJobs(rng), {
        minJobs,
        kind: rng() < 0.5 ? "table" : undefined,
      });
      assertClean(r);
      for (const s of r.suggestions) {
        expect(s.multiplier).toBeGreaterThanOrEqual(0.5);
        expect(s.multiplier).toBeLessThanOrEqual(3);
        expect(s.jobIds.length).toBeGreaterThanOrEqual(minJobs);
        if (s.clamped) expect([0.5, 3]).toContain(s.multiplier);
        else expect(s.multiplier).toBe(s.medianRatio);
      }
      for (const s of r.tooFewJobs) expect(s.jobCount).toBeLessThan(minJobs);
    });
  });
  test("price helpers", () => {
    eachCase(13, (rng) => {
      const cost = int(rng, 0, 10_000_000);
      const margin = int(rng, 0, 9999) / 100;
      const byMargin = priceFromCostAndMargin(cost, margin);
      assertClean(byMargin);
      expect(byMargin.priceCents).toBeGreaterThanOrEqual(cost);
      assertClean(priceFromCostAndMarkup(cost, decimal(rng, 500, 2)));
      assertClean(marginAndMarkupFromPrice(cost, int(rng, 0, 10_000_000)));
    });
  });
});

describe("money text", () => {
  test("formatCents and parseMoneyToCents round-trip", () => {
    eachCase(14, (rng) => {
      const cents = int(rng, 0, 1) ? int(rng, 0, 10000) : int(rng, 0, 100_000_000_000);
      expect(parseMoneyToCents(formatCents(cents))).toBe(cents);
      expect(parseMoneyToCents(formatCents(cents).replace(/[$,]/g, ""))).toBe(cents);
    });
  });
});
