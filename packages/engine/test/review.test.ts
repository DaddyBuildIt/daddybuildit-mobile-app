// Defects found in the independent review of the engine (2026-12-05). Each test failed
// before its fix. The numbers are worked out by hand in the comment above each test.
import { describe, expect, test } from "vitest";
import {
  applyMultipliers,
  canonicalizeQuote,
  computeCloseout,
  computeJobCheck,
  computeQuote,
  computeShopRate,
  EngineError,
  suggestMultipliers,
  unitLabel,
  UNITS,
  type EngineErrorCode,
  type QuoteInput,
  type StageMinutes,
} from "../src/index";
import { decimal, int, randomStageMinutes, seeded } from "./support/random";

function expectCode(fn: () => unknown, code: EngineErrorCode, field?: string): void {
  let thrown: unknown;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }
  expect(thrown, `expected ${code}`).toBeInstanceOf(EngineError);
  expect((thrown as EngineError).code).toBe(code);
  if (field !== undefined) expect((thrown as EngineError).field).toBe(field);
}

// Exact arithmetic on decimal text, for checking that a working step's formula gives its value.
function frac(text: string): [bigint, bigint] {
  const t = text.replace(/[$,]/g, "");
  const [whole = "0", part = ""] = t.split(".");
  return [BigInt(whole + part), 10n ** BigInt(part.length)];
}
function roundHalfAway(n: bigint, d: bigint): bigint {
  const neg = n < 0n !== d < 0n;
  const a = n < 0n ? -n : n;
  const b = d < 0n ? -d : d;
  const q = a / b + ((a % b) * 2n >= b ? 1n : 0n);
  return neg ? -q : q;
}
/** "$1,234.56" -> 123456n */
function cents(text: string): bigint {
  const neg = text.startsWith("-");
  const [n, d] = frac(neg ? text.slice(1) : text);
  const c = (n * 100n) / d;
  return neg ? -c : c;
}
/** A divisor written as "32.3 hours" or "(1,688 minutes / 60)", as an exact fraction of hours. */
function hoursDivisor(text: string): [bigint, bigint] {
  const minutes = /^\(([\d,.]+) minutes \/ 60\)$/.exec(text);
  if (minutes) {
    const [n, d] = frac(minutes[1]!);
    return [n, d * 60n];
  }
  const hours = /^([\d,.]+) hours?$/.exec(text);
  if (!hours) throw new Error(`not a divisor in hours: ${text}`);
  return frac(hours[1]!);
}

describe("a shop rate result can be passed to the job check", () => {
  // Overhead $2.00 a month = $24.00 a year; helper wages $200.00 a year; pay wanted $0.00;
  // 48 x 40 x 50% = 960 hours.
  // Rate = $224.00 / 960 = 23.33 cents -> 23. Overhead = $24.00 / 960 = 2.5 cents -> 3.
  // Helpers = $200.00 / 960 = 20.83 cents -> 21. Pay share = 23 - 3 - 21 = -1 cent
  // (README rounding rule 8: "at 0 pay even -$0.01").
  // The README says the job check takes "e.g. a ShopRateResult", but it threw NEGATIVE_MONEY.
  // The pay wanted is $0.00, so the job check compares with $0.00 an hour.
  const rate = computeShopRate({
    overheadLines: [{ id: "rent", name: "Rent", monthlyCents: 200 }],
    payWantedYearCents: 0,
    helperWagesYearCents: 20000,
    weeksPerYear: 48,
    hoursPerWeek: 40,
    billablePercent: 50,
  });
  test("the pay share really is -1 cent", () => {
    expect([rate.rateCents, rate.overheadPerHourCents, rate.helperWagesPerHourCents]).toEqual([
      23, 3, 21,
    ]);
    expect(rate.payPerHourCents).toBe(-1);
  });
  test("the job check takes it as no pay wanted", () => {
    // Fee $1,850 x 3% = $55.50. Overhead 3 cents x 28 = 84 cents.
    // Left over $1,850 - $55.50 - $420 - $90 - $0.84 = $1,283.66; / 28 = $45.845 -> $45.85.
    const j = computeJobCheck({
      priceCents: 185000,
      materialsCents: 42000,
      otherCostsCents: 9000,
      cardFeePercent: 3,
      hours: 28,
      shopRate: rate,
    });
    expect(j.overheadCents).toBe(84);
    expect(j.leftOverPerHourCents).toBe(4585);
    expect(j.wantedPayPerHourCents).toBe(0);
    expect(j.gapPerHourCents).toBe(4585);
    expect(j.wantedTotalCents).toBe(0);
    // ($0 + $420 + $90 + $0.84) / 0.97 = $510.84 / 0.97 = $526.639... -> $526.64
    expect(j.priceToHitCents).toBe(52664);
  });
  test("a pay below zero given any other way is still refused", () => {
    const base = { priceCents: 1, materialsCents: 0, otherCostsCents: 0, cardFeePercent: 0 };
    expectCode(
      () =>
        computeJobCheck({
          ...base,
          hours: 1,
          shopRate: { overheadPerHourCents: 0, payPerHourCents: -2 },
        }),
      "NEGATIVE_MONEY",
      "shopRate.payPerHourCents",
    );
    expectCode(
      () => computeJobCheck({ ...base, hours: 1, wantedPayPerHourCents: -1 }),
      "NEGATIVE_MONEY",
      "wantedPayPerHourCents",
    );
  });
});

describe("every working step's formula gives its value", () => {
  // Overhead $900 a month = $10,800 a year, pay $42,000, 46 weeks x 35 hours x 33.33%
  // = 536.613 hours. Rate = $52,800 / 536.613 = $98.3944 -> $98.39.
  // The working used to say "/ 536.61 hours", and $52,800 / 536.61 = $98.3950 -> $98.40.
  test("shop rate: the hours are shown exactly", () => {
    const r = computeShopRate({
      overheadLines: [{ id: "rent", name: "Rent", monthlyCents: 90000 }],
      payWantedYearCents: 4_200_000,
      weeksPerYear: 46,
      hoursPerWeek: 35,
      billablePercent: 33.33,
    });
    expect(r.rateCents).toBe(9839);
    expect(r.working.find((s) => s.label === "Billable hours a year")?.value).toBe("536.613 hours");
    expect(r.working.find((s) => s.label === "Shop rate")).toEqual({
      label: "Shop rate",
      formula: "($10,800.00 overhead + $42,000.00 pay) / 536.613 hours",
      value: "$98.39 an hour",
    });
  });

  test("shop rate, any input", () => {
    const rng = seeded(41);
    for (let i = 0; i < 2000; i++) {
      const r = computeShopRate({
        overheadLines: [{ id: "o", name: "Rent", monthlyCents: int(rng, 0, 400000) }],
        payWantedYearCents: int(rng, 0, 15_000_000),
        helperWagesYearCents: int(rng, 0, 1) ? 0 : int(rng, 0, 6_000_000),
        weeksPerYear: decimal(rng, 52, 3, 1),
        hoursPerWeek: decimal(rng, 80, 3, 1),
        billablePercent: decimal(rng, 100, 2, 1),
      });
      const s = r.working.find((w) => w.label === "Shop rate")!;
      const m = /^\((.*)\) \/ (.*)$/.exec(s.formula)!;
      const total = m[1]!.split(" + ").reduce((a, part) => a + cents(part.split(" ")[0]!), 0n);
      const [hn, hd] = hoursDivisor(m[2]!);
      expect(`$${roundHalfAway(total * hd, hn)}`).toBe(`$${cents(s.value.split(" ")[0]!)}`);
    }
  });

  // The table close-out: quoted 1,688 minutes = 28.1333 hours, shown as 28.13.
  // ($4,780.00 - $955.24 - $150.00) / 28.1333 = $3,674.76 / 28.1333 = $130.6194 -> $130.62,
  // but the working said "/ 28.13 hours", and $3,674.76 / 28.13 = $130.6349 -> $130.63.
  test("close-out: profit per hour divides by the exact time", () => {
    const r = computeCloseout({
      priceCents: 478000,
      quotedMinutesByStage: { design: 90, milling: 300, joinery: 720, sanding: 333, finish: 245 },
      quotedMaterialsCents: 95524,
      quotedExtrasCents: 15000,
      actualMinutesByStage: { design: 75, milling: 300, joinery: 900, sanding: 333, finish: 330 },
      actualMaterialsCents: 101250,
      actualExtrasCents: 15000,
    });
    expect(r.quotedProfitPerHourCents).toBe(13062);
    expect(r.working.find((s) => s.label === "Profit per hour, as quoted")).toEqual({
      label: "Profit per hour, as quoted",
      formula: "($4,780.00 price - $955.24 materials - $150.00 extras) / (1,688 minutes / 60)",
      value: "$130.62 an hour",
    });
    // 1,938 minutes is exactly 32.3 hours, so that one still reads in hours.
    expect(r.working.find((s) => s.label === "Profit per hour, actual")?.formula).toBe(
      "($4,780.00 price - $1,012.50 materials - $150.00 extras) / 32.3 hours",
    );
  });

  // Quoted 25 minutes = 0.4167 hours -> 0.42; actual 35 minutes = 0.5833 -> 0.58.
  // The working said "0.58 hours actual - 0.42 hours quoted" = 0.16, with the value 0.17
  // (10 minutes = 0.1667 hours). In minutes the formula gives the value exactly.
  test("close-out: the total time is worked in minutes", () => {
    const r = computeCloseout({
      priceCents: 10000,
      quotedMinutesByStage: { sanding: 25 },
      quotedMaterialsCents: 0,
      quotedExtrasCents: 0,
      actualMinutesByStage: { sanding: 35 },
      actualMaterialsCents: 0,
      actualExtrasCents: 0,
    });
    expect(r.working.find((s) => s.label === "Total time")).toEqual({
      label: "Total time",
      formula: "35 actual - 25 quoted minutes",
      value: "+10 minutes, 0.17 hours",
    });
  });

  test("close-out, any input", () => {
    const rng = seeded(42);
    for (let i = 0; i < 2000; i++) {
      const r = computeCloseout({
        priceCents: int(rng, 0, 1_000_000),
        quotedMinutesByStage: randomStageMinutes(rng),
        quotedMaterialsCents: int(rng, 0, 200000),
        quotedExtrasCents: int(rng, 0, 20000),
        actualMinutesByStage: randomStageMinutes(rng),
        actualMaterialsCents: int(rng, 0, 200000),
        actualExtrasCents: int(rng, 0, 20000),
      });
      for (const label of ["Profit per hour, actual", "Profit per hour, as quoted"]) {
        const s = r.working.find((w) => w.label === label)!;
        if (s.value.startsWith("none")) continue;
        const m = /^\((\S+) price - (\S+) materials - (\S+) extras\) \/ (.*)$/.exec(s.formula)!;
        const left = cents(m[1]!) - cents(m[2]!) - cents(m[3]!);
        const [hn, hd] = hoursDivisor(m[4]!);
        expect(roundHalfAway(left * hd, hn)).toBe(cents(s.value.split(" ")[0]!));
      }
      const t = r.working.find((w) => w.label === "Total time")!;
      const tm = /^(\S+) actual - (\S+) quoted minutes$/.exec(t.formula)!;
      const [an, ad] = frac(tm[1]!);
      const [qn, qd] = frac(tm[2]!);
      const [dn, dd] = frac(t.value.replace(/^\+/, "").replace(/^-/, "").split(" ")[0]!);
      const sign = t.value.startsWith("-") ? -1n : 1n;
      expect((an * qd - qn * ad) * dd).toBe(sign * dn * ad * qd);
    }
  });

  // Limits 1 and 1, every job took twice as long: the median 2 is held to the highest
  // allowed (also the lowest). The working said "held to the lowest allowed".
  test("suggestions: a median above the limits is held to the highest", () => {
    const jobs = ["A", "B", "C"].map((id) => ({
      id,
      quotedMinutesByStage: { milling: 100 },
      actualMinutesByStage: { milling: 200 },
    }));
    const r = suggestMultipliers(jobs, { minMultiplier: 1, maxMultiplier: 1 });
    expect(r.suggestions[0]).toMatchObject({ multiplier: 1, medianRatio: 2, clamped: true });
    expect(r.working.find((s) => s.label === "milling multiplier")?.formula).toBe(
      "actual / quoted minutes on 3 jobs (A, B, C), smallest to largest: 2, 2, 2; the middle one is 2, held to the highest allowed, 1",
    );
  });
});

describe("lists with holes are refused, not skipped", () => {
  // [a, , b] has a hole at index 1. Array map skips holes, so the hole was never checked:
  // computeQuote gave a result with a hole in materials, and canonicalizeQuote wrote
  // "[{...},,{...}]", which is not JSON. A null entry was already refused (MISSING_FIELD).
  const line = { id: "a", name: "Pine", quantity: 1, unit: "each" as const, unitCostCents: 100 };
  const holey = <T>(first: T, last: T): T[] => {
    const list: T[] = [first];
    list[2] = last;
    return list;
  };
  const quote: QuoteInput = {
    shopRateCents: 7104,
    materials: holey(line, { ...line, id: "b" }),
    labour: [],
    extras: [],
    marginPercent: 30,
    finalRounding: "none",
  };
  test("quote and fingerprint", () => {
    expectCode(() => computeQuote(quote), "MISSING_FIELD", "materials[1]");
    expectCode(() => canonicalizeQuote(quote), "MISSING_FIELD", "materials[1]");
    expectCode(
      () => computeQuote({ ...quote, materials: [], labour: new Array(2) }),
      "MISSING_FIELD",
      "labour[0]",
    );
  });
  test("shop rate, suggestions and applyMultipliers", () => {
    const o = { id: "o", name: "Rent", monthlyCents: 100 };
    expectCode(
      () =>
        computeShopRate({
          overheadLines: holey(o, { ...o, id: "p" }),
          payWantedYearCents: 0,
          weeksPerYear: 48,
          hoursPerWeek: 40,
          billablePercent: 50,
        }),
      "MISSING_FIELD",
      "overheadLines[1]",
    );
    const job = { id: "j", quotedMinutesByStage: {}, actualMinutesByStage: {} };
    expectCode(
      () => suggestMultipliers(holey(job, { ...job, id: "k" })),
      "MISSING_FIELD",
      "closedJobs[1]",
    );
    const l = { id: "l", stage: "x", minutes: 10 };
    expectCode(
      () => applyMultipliers(holey(l, { ...l, id: "m" }), { x: 2 }),
      "MISSING_FIELD",
      "labourLines[1]",
    );
    expectCode(
      () =>
        applyMultipliers([l], holey({ stage: "x", multiplier: 2 }, { stage: "y", multiplier: 2 })),
      "MISSING_FIELD",
      "multipliers[1]",
    );
  });
});

describe("minutes by stage and multipliers must be plain objects", () => {
  // A Map has no own keys, so it was read as "no stages": the close-out said no time was
  // logged and applyMultipliers changed nothing, with no error.
  const asMinutes = (m: Map<string, number>) => m as unknown as StageMinutes;
  test("close-out", () => {
    expectCode(
      () =>
        computeCloseout({
          priceCents: 100000,
          quotedMinutesByStage: asMinutes(new Map([["joinery", 60]])),
          quotedMaterialsCents: 0,
          quotedExtrasCents: 0,
          actualMinutesByStage: { joinery: 90 },
          actualMaterialsCents: 0,
          actualExtrasCents: 0,
        }),
      "INVALID_INPUT",
      "quotedMinutesByStage",
    );
  });
  test("suggestions and applyMultipliers", () => {
    expectCode(
      () =>
        suggestMultipliers([
          {
            id: "j",
            quotedMinutesByStage: { x: 1 },
            actualMinutesByStage: asMinutes(new Map([["x", 2]])),
          },
        ]),
      "INVALID_INPUT",
      "closedJobs[0].actualMinutesByStage",
    );
    expectCode(
      () =>
        applyMultipliers([{ id: "l", stage: "x", minutes: 10 }], asMinutes(new Map([["x", 2]]))),
      "INVALID_INPUT",
      "multipliers",
    );
  });
  test("objects with no prototype still work", () => {
    const quoted = Object.assign(Object.create(null) as StageMinutes, { joinery: 60 });
    const r = computeCloseout({
      priceCents: 100000,
      quotedMinutesByStage: quoted,
      quotedMaterialsCents: 0,
      quotedExtrasCents: 0,
      actualMinutesByStage: { joinery: 90 },
      actualMaterialsCents: 0,
      actualExtrasCents: 0,
    });
    expect(r.stages[0]?.ratio).toBe(1.5);
  });
});

describe("the unit table cannot be changed by a caller", () => {
  // UNITS was frozen, but not the entries in it: UNITS[1].pluralLabel = "XX" changed every
  // later quote's working ("42.5 XX x $14.00 a unit").
  test("entries are frozen", () => {
    for (const u of UNITS) expect(Object.isFrozen(u)).toBe(true);
    expect(() => {
      (UNITS[1] as { pluralLabel: string }).pluralLabel = "XX";
    }).toThrow(TypeError);
    expect(unitLabel("board_foot", 2)).toBe("board feet");
  });
});
