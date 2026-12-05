// Parity with the owner's approved calculator math (prototype/reference/calc-core.mjs).
// Every case in prototype/reference/calc-core.test.mjs is run through calc-core AND the
// engine here, and the numbers must be the same. Where calc-core returns ok: false with a
// reason, the engine throws an EngineError with the matching code instead.
//
// Intentional differences, each checked below so they cannot drift:
// - calc-core's parseMoney rounds "1.005" to 101 cents; parseMoneyToCents is strict and throws
//   TOO_MANY_DECIMALS (the brief: "never floats through"). The same 100.5 cents worked out as a
//   material line (1.005 x $1.00) does round to 101, as calc-core's roundHalfUp(1.005 x 100) does.
// - calc-core returns null or "-" for blanks, junk, NaN and Infinity; the engine throws EngineError.
// - calc-core's marginMarkup says ok: false ("zero") for a cost and price both 0; the engine
//   returns profit 0 with margin and markup both null.
// - calc-core's parseNumber("30%") and formatPercent are screen helpers, not engine API; the
//   engine takes percents as numbers and returns them as numbers rounded to 2 places.
import { describe, expect, test } from "vitest";
import {
  computeJobCheck,
  computeQuote,
  computeShopRate,
  EngineError,
  formatCents,
  marginAndMarkupFromPrice,
  marginFromMarkup,
  parseMoneyToCents,
  priceFromCostAndMargin,
  priceFromCostAndMarkup,
  type EngineErrorCode,
} from "../src/index";

// calc-core.mjs is plain JavaScript with no type declarations, so it is typed as any here.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore TS7016: no declaration file for the reference JavaScript
import * as calcCore from "../../../prototype/reference/calc-core.mjs";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const c: any = calcCore;

function expectCode(fn: () => unknown, code: EngineErrorCode): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(EngineError);
    expect((e as EngineError).code).toBe(code);
    return;
  }
  throw new Error(`expected EngineError ${code}, but nothing was thrown`);
}

function shopRateBoth(args: {
  overheadMonthlyCents: number[];
  payYearCents: number | null;
  weeks: number | null;
  hoursPerWeek: number;
  billablePct: number;
}) {
  const core = c.shopRate(args);
  const run = () =>
    computeShopRate({
      overheadLines: args.overheadMonthlyCents.map((m, i) => ({
        id: `o${i}`,
        name: `Line ${i}`,
        monthlyCents: m,
      })),
      payWantedYearCents: args.payYearCents ?? 0,
      weeksPerYear: args.weeks as number,
      hoursPerWeek: args.hoursPerWeek,
      billablePercent: args.billablePct,
    });
  return { core, run };
}

function expectSameShopRate(
  core: Record<string, number>,
  mine: ReturnType<typeof computeShopRate>,
): void {
  expect(mine.rateCents).toBe(core.rateCents);
  expect(mine.overheadPerHourCents).toBe(core.overheadPerHourCents);
  expect(mine.payPerHourCents).toBe(core.payPerHourCents);
  expect(mine.yearlyOverheadCents).toBe(core.yearlyOverheadCents);
  expect(mine.monthlyOverheadCents).toBe(core.monthlyOverheadCents);
  expect(mine.billableHoursPerYear).toBe(core.billableHours);
}

interface JobArgs {
  priceCents: number | null;
  materialsCents: number;
  otherCents: number;
  feePct: number;
  hours: number | null;
  overheadPerHourCents: number;
  wantedPayPerHourCents?: number;
}

function jobBoth(args: JobArgs) {
  const core = c.jobCheck(args);
  const run = () =>
    computeJobCheck({
      priceCents: args.priceCents as number,
      materialsCents: args.materialsCents,
      otherCostsCents: args.otherCents,
      cardFeePercent: args.feePct,
      hours: args.hours as number,
      overheadPerHourCents: args.overheadPerHourCents,
      wantedPayPerHourCents: args.wantedPayPerHourCents ?? null,
    });
  return { core, run };
}

function expectSameJob(
  core: Record<string, number | null>,
  mine: ReturnType<typeof computeJobCheck>,
): void {
  expect(core.ok).toBe(true);
  expect(mine.feesCents).toBe(core.feesCents);
  expect(mine.overheadCents).toBe(core.overheadCents);
  expect(mine.leftOverCents).toBe(core.netCents);
  expect(mine.leftOverPerHourCents).toBe(core.paidPerHourCents);
  expect(mine.beforeOverheadPerHourCents).toBe(core.beforeOverheadPerHourCents);
  if (core.wantedPayPerHourCents !== undefined) {
    expect(mine.wantedPayPerHourCents).toBe(core.wantedPayPerHourCents);
    expect(mine.gapPerHourCents).toBe(core.gapPerHourCents);
    expect(mine.priceToHitCents).toBe(core.priceToHitCents);
    if (core.wantedTotalCents !== undefined)
      expect(mine.wantedTotalCents).toBe(core.wantedTotalCents);
  }
}

describe("roundHalfUp cases, through the engine", () => {
  test("half goes up", () => {
    // 0.5 cent: 10 cents x 5% fee = 0.5 -> 1 (calc-core: roundHalfUp(0.5) = 1).
    const half = computeJobCheck({
      priceCents: 10,
      materialsCents: 0,
      otherCostsCents: 0,
      cardFeePercent: 5,
      hours: 1,
    });
    expect(half.feesCents).toBe(c.roundHalfUp(0.5));
    // 2.5 cents: 1 cent at 150% markup = 2.5 -> 3 (calc-core: roundHalfUp(2.5) = 3).
    expect(priceFromCostAndMarkup(1, 150).priceCents).toBe(c.roundHalfUp(2.5));
    // 100.5 cents: 1.005 x $1.00 as a material line -> 101 (calc-core: roundHalfUp(1.005 * 100) = 101).
    const q = computeQuote({
      shopRateCents: 0,
      materials: [{ id: "m", name: "x", quantity: 1.005, unit: "each", unitCostCents: 100 }],
      labour: [],
      extras: [],
      marginPercent: 0,
      finalRounding: "none",
    });
    expect(q.materials[0]?.totalCents).toBe(c.roundHalfUp(1.005 * 100));
  });
  test("no negative zero", () => {
    // -1 cent left over over 5 hours = -0.2 cents an hour -> 0, never -0 (calc-core: roundHalfUp(-0.2) = 0).
    const r = computeJobCheck({
      priceCents: 1,
      materialsCents: 2,
      otherCostsCents: 0,
      cardFeePercent: 0,
      hours: 5,
    });
    expect(r.leftOverPerHourCents).toBe(c.roundHalfUp(-0.2));
    expect(Object.is(r.leftOverPerHourCents, 0)).toBe(true);
  });
  test("Infinity is refused, not turned into NaN", () => {
    expect(Number.isNaN(c.roundHalfUp(Infinity))).toBe(true);
    expectCode(() => formatCents(Infinity), "NOT_A_NUMBER");
  });
});

describe("parse: money, blanks, junk, negatives, huge", () => {
  test("same numbers where calc-core gives one", () => {
    expect(parseMoneyToCents("$1,234.56")).toBe(c.parseMoney("$1,234.56"));
    expect(parseMoneyToCents("$1,234.56")).toBe(123456);
  });
  test("where calc-core gives null, the engine throws", () => {
    expect(c.parseMoney("")).toBeNull();
    expectCode(() => parseMoneyToCents(""), "EMPTY_TEXT");
    expect(c.parseMoney("abc")).toBeNull();
    expectCode(() => parseMoneyToCents("abc"), "INVALID_MONEY_TEXT");
    expect(c.parseMoney("-5")).toBeNull();
    expectCode(() => parseMoneyToCents("-5"), "NEGATIVE_MONEY");
    expect(c.parseMoney(".")).toBeNull();
    expectCode(() => parseMoneyToCents("."), "INVALID_MONEY_TEXT");
    expect(c.parseMoney("1e9999")).toBeNull();
    expectCode(() => parseMoneyToCents("1e9999"), "INVALID_MONEY_TEXT");
    expect(c.parseMoney("2000000000")).toBeNull();
    expectCode(() => parseMoneyToCents("2000000000"), "MONEY_TOO_LARGE");
  });
  test("intentional: fractions of a cent are refused, not rounded", () => {
    expect(c.parseMoney("1.005")).toBe(101);
    expectCode(() => parseMoneyToCents("1.005"), "TOO_MANY_DECIMALS");
  });
});

describe("formatMoney", () => {
  test("same text", () => {
    for (const cents of [123456, 5, 0, -0, -250, 100000000000]) {
      expect(formatCents(cents)).toBe(c.formatMoney(cents));
    }
    expect(formatCents(-250)).toBe("-$2.50");
    expect(formatCents(-0)).toBe("$0.00");
  });
  test('where calc-core shows "-", the engine throws', () => {
    expect(c.formatMoney(NaN)).toBe("-");
    expectCode(() => formatCents(NaN), "NOT_A_NUMBER");
    expectCode(() => formatCents(Infinity), "NOT_A_NUMBER");
    expectCode(() => formatCents(null as unknown as number), "MISSING_FIELD");
  });
});

describe("formatPercent", () => {
  test("the margin for a 30% markup shows as 23.1% either way", () => {
    expect(c.formatPercent(23.0769)).toBe("23.1%");
    expect(marginFromMarkup(30).toFixed(1) + "%").toBe(c.formatPercent(c.marginFromMarkup(30)));
  });
});

describe("shopRate", () => {
  test("worked example: 750 a month, 60,000 pay, 960 hours", () => {
    const { core, run } = shopRateBoth({
      overheadMonthlyCents: [60000, 15000],
      payYearCents: 6000000,
      weeks: 48,
      hoursPerWeek: 40,
      billablePct: 50,
    });
    const mine = run();
    expectSameShopRate(core, mine);
    expect(mine.rateCents).toBe(7188);
    expect(mine.overheadPerHourCents).toBe(938);
    expect(mine.payPerHourCents).toBe(6250);
  });
  test("edge cases", () => {
    const base = {
      overheadMonthlyCents: [100000],
      payYearCents: 5000000,
      weeks: 50,
      hoursPerWeek: 40,
      billablePct: 50,
    };
    const cases: [Record<string, number | null>, string, EngineErrorCode][] = [
      [{ hoursPerWeek: 0 }, "nohours", "ZERO_BILLABLE_HOURS"],
      [{ billablePct: 0 }, "nohours", "ZERO_BILLABLE_HOURS"],
      [{ weeks: 0 }, "nohours", "ZERO_BILLABLE_HOURS"],
      [{ weeks: null }, "missing", "MISSING_FIELD"],
      [{ billablePct: 101 }, "range", "OUT_OF_RANGE"],
      [{ weeks: 53 }, "range", "OUT_OF_RANGE"],
    ];
    for (const [change, reason, code] of cases) {
      const { core, run } = shopRateBoth({ ...base, ...change } as Parameters<
        typeof shopRateBoth
      >[0]);
      expect(core.ok).toBe(false);
      expect(core.reason).toBe(reason);
      expectCode(run, code);
    }
    const blank = shopRateBoth({ ...base, overheadMonthlyCents: [], payYearCents: null });
    expect(blank.core.ok).toBe(true);
    expectSameShopRate(blank.core, blank.run());
    expect(blank.run().rateCents).toBe(0);
    const big = shopRateBoth({
      overheadMonthlyCents: [1e11],
      payYearCents: 1e11,
      weeks: 52,
      hoursPerWeek: 168,
      billablePct: 100,
    });
    expect(big.core.ok).toBe(true);
    expectSameShopRate(big.core, big.run());
    expect(Number.isFinite(big.run().rateCents)).toBe(true);
  });
});

describe("jobCheck", () => {
  test("worked example: $2,000, 3% fee, 30 hours", () => {
    const args = {
      priceCents: 200000,
      materialsCents: 40000,
      otherCents: 10000,
      feePct: 3,
      hours: 30,
      overheadPerHourCents: 938,
      wantedPayPerHourCents: 6250,
    };
    const { core, run } = jobBoth(args);
    const mine = run();
    expectSameJob(core, mine);
    expect(mine.feesCents).toBe(6000);
    expect(mine.overheadCents).toBe(28140);
    expect(mine.leftOverCents).toBe(115860);
    expect(mine.leftOverPerHourCents).toBe(3862);
    expect(mine.gapPerHourCents).toBe(3862 - 6250);
    expect(mine.wantedTotalCents).toBe(187500);
    expect(mine.priceToHitCents).toBe(273856);
    expect(mine.beforeOverheadPerHourCents).toBe(4800);
    const again = jobBoth({ ...args, priceCents: mine.priceToHitCents });
    const mineAgain = again.run();
    expectSameJob(again.core, mineAgain);
    expect(Math.abs(mineAgain.leftOverPerHourCents - 6250)).toBeLessThanOrEqual(1);
  });
  test("the owner preview job matches calc-core exactly", () => {
    // $1,850, $420, $90, 3%, 28 hours at the $71.04 rate (overhead $13.75, pay $57.29).
    const { core, run } = jobBoth({
      priceCents: 185000,
      materialsCents: 42000,
      otherCents: 9000,
      feePct: 3,
      hours: 28,
      overheadPerHourCents: 1375,
      wantedPayPerHourCents: 5729,
    });
    const mine = run();
    expectSameJob(core, mine);
    expect(core.paidPerHourCents).toBe(3213);
    expect(core.netCents).toBe(89950);
    expect(core.beforeOverheadPerHourCents).toBe(4588);
    expect(core.priceToHitCents).toBe(257641);
  });
  test("edge cases", () => {
    const b = {
      priceCents: 100000,
      materialsCents: 10000,
      otherCents: 0,
      feePct: 0,
      hours: 10,
      overheadPerHourCents: 0,
    };
    let both = jobBoth(b);
    expectSameJob(both.core, both.run());
    expect(both.run().leftOverPerHourCents).toBe(9000);

    const refused: [Partial<JobArgs>, string | undefined, EngineErrorCode][] = [
      [{ hours: 0 }, "nohours", "ZERO_HOURS"],
      [{ hours: null }, "nohours", "MISSING_FIELD"],
      [{ priceCents: null }, "noprice", "MISSING_FIELD"],
      [{ feePct: 101 }, "range", "OUT_OF_RANGE"],
    ];
    for (const [change, reason, code] of refused) {
      both = jobBoth({ ...b, ...change });
      expect(both.core.ok).toBe(false);
      expect(both.core.reason).toBe(reason);
      expectCode(both.run, code);
    }

    both = jobBoth({ ...b, feePct: 100, wantedPayPerHourCents: 5000 });
    expectSameJob(both.core, both.run());
    expect(both.run().feesCents).toBe(100000);
    expect(both.run().priceToHitCents).toBeNull();

    both = jobBoth({ ...b, priceCents: 0, materialsCents: 0 });
    expectSameJob(both.core, both.run());
    expect(both.run().leftOverPerHourCents).toBe(0);

    both = jobBoth({ ...b, priceCents: 10, materialsCents: 0, feePct: 5, hours: 1 });
    expectSameJob(both.core, both.run());
    expect(both.run().feesCents).toBe(1);

    both = jobBoth({ ...b, materialsCents: 200000 });
    expectSameJob(both.core, both.run());
    expect(both.run().leftOverPerHourCents).toBe(-10000);

    both = jobBoth({ ...b, priceCents: 1e11, hours: 1e6 });
    expectSameJob(both.core, both.run());
    expect(Number.isFinite(both.run().leftOverPerHourCents)).toBe(true);
  });
});

describe("marginMarkup", () => {
  test("worked examples", () => {
    const coreA = c.marginMarkup({ costCents: 10000, known: "markup", value: 30 });
    const a = priceFromCostAndMarkup(10000, 30);
    expect(a.priceCents).toBe(coreA.priceCents);
    expect(a.profitCents).toBe(coreA.profitCents);
    expect(a.marginPercent?.toFixed(1)).toBe(coreA.marginPct.toFixed(1));
    expect(a.markupPercent).toBe(coreA.markupPct);
    expect(a.priceCents).toBe(13000);

    const coreB = c.marginMarkup({ costCents: 10000, known: "margin", value: 30 });
    const b = priceFromCostAndMargin(10000, 30);
    expect(b.priceCents).toBe(coreB.priceCents);
    expect(b.profitCents).toBe(coreB.profitCents);
    expect(b.markupPercent?.toFixed(2)).toBe(coreB.markupPct.toFixed(2));
    expect(b.priceCents).toBe(14286);
    expect(b.markupPercent).toBe(42.86);

    const coreP = c.marginMarkup({ costCents: 10000, known: "price", value: 20000 });
    const p = marginAndMarkupFromPrice(10000, 20000);
    expect(p.markupPercent).toBe(coreP.markupPct);
    expect(p.marginPercent).toBe(coreP.marginPct);
    expect(p.profitCents).toBe(coreP.profitCents);

    expect(marginFromMarkup(30).toFixed(1)).toBe(c.marginFromMarkup(30).toFixed(1));
    expect(marginFromMarkup(100)).toBe(c.marginFromMarkup(100));
  });
  test("edge cases", () => {
    expect(c.marginMarkup({ costCents: 10000, known: "margin", value: 100 }).reason).toBe(
      "margin100",
    );
    expectCode(() => priceFromCostAndMargin(10000, 100), "MARGIN_OUT_OF_RANGE");
    expect(c.marginMarkup({ costCents: 10000, known: "margin", value: 250 }).reason).toBe(
      "margin100",
    );
    expectCode(() => priceFromCostAndMargin(10000, 250), "MARGIN_OUT_OF_RANGE");
    const near = c.marginMarkup({ costCents: 10000, known: "margin", value: 99.9 });
    expect(near.ok).toBe(true);
    expect(priceFromCostAndMargin(10000, 99.9).priceCents).toBe(near.priceCents);
    expect(c.marginMarkup({ costCents: null, known: "markup", value: 30 }).reason).toBe("nocost");
    expectCode(() => priceFromCostAndMarkup(null as unknown as number, 30), "MISSING_FIELD");
    expect(c.marginMarkup({ costCents: 10000, known: "markup", value: null }).reason).toBe(
      "novalue",
    );
    expectCode(() => priceFromCostAndMarkup(10000, null as unknown as number), "MISSING_FIELD");

    const coreZ = c.marginMarkup({ costCents: 0, known: "price", value: 5000 });
    const z = marginAndMarkupFromPrice(0, 5000);
    expect(z.markupPercent).toBe(coreZ.markupPct);
    expect(z.markupPercent).toBeNull();
    expect(z.marginPercent).toBe(coreZ.marginPct);
    expect(z.marginPercent).toBe(100);

    // Intentional: calc-core says ok: false ("zero"); the engine gives both percents as null.
    expect(c.marginMarkup({ costCents: 0, known: "price", value: 0 }).ok).toBe(false);
    const zz = marginAndMarkupFromPrice(0, 0);
    expect([zz.profitCents, zz.marginPercent, zz.markupPercent]).toEqual([0, null, null]);

    const coreLoss = c.marginMarkup({ costCents: 10000, known: "price", value: 8000 });
    const loss = marginAndMarkupFromPrice(10000, 8000);
    expect(loss.profitCents).toBe(coreLoss.profitCents);
    expect(loss.marginPercent).toBe(coreLoss.marginPct);
    expect(loss.marginPercent).toBe(-25);

    const even = marginAndMarkupFromPrice(10000, 10000);
    expect(even.profitCents).toBe(
      c.marginMarkup({ costCents: 10000, known: "price", value: 10000 }).profitCents,
    );
    expect(Object.is(even.profitCents, 0)).toBe(true);

    expect(priceFromCostAndMarkup(10000, 0).priceCents).toBe(
      c.marginMarkup({ costCents: 10000, known: "markup", value: 0 }).priceCents,
    );
    expect(priceFromCostAndMarkup(5, 10).priceCents).toBe(
      c.marginMarkup({ costCents: 5, known: "markup", value: 10 }).priceCents,
    );
    expect(priceFromCostAndMarkup(5, 10).priceCents).toBe(6);

    const coreBig = c.marginMarkup({ costCents: 1e11, known: "markup", value: 1e6 });
    const big = priceFromCostAndMarkup(1e11, 1e6);
    expect(big.priceCents).toBe(coreBig.priceCents);
    expect(Number.isFinite(big.priceCents)).toBe(true);
  });
});
