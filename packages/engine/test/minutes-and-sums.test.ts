// The job check in whole minutes, and sumCents (engine 1.0.1, additive). Each test failed
// before the change. Screens keep time in whole minutes, so the engine takes minutes as they
// are and never needs a screen to round them into decimal hours.
import { describe, expect, test } from "vitest";
import {
  computeJobCheck,
  computeShopRate,
  EngineError,
  MAX_INPUT_CENTS,
  sumCents,
  type EngineErrorCode,
  type JobCheckInput,
  type JobCheckResult,
} from "../src/index";
import { int, seeded } from "./support/random";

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
  expect((thrown as EngineError).message).not.toMatch(/[–—]/);
}

const RATE = computeShopRate({
  overheadLines: [{ id: "rent", name: "Rent", monthlyCents: 110000 }],
  payWantedYearCents: 5_500_000,
  weeksPerYear: 48,
  hoursPerWeek: 40,
  billablePercent: 50,
}); // $71.04: overhead $13.75, pay $57.29

const JOB = {
  priceCents: 185000,
  materialsCents: 42000,
  otherCostsCents: 9000,
  cardFeePercent: 3,
  shopRate: RATE,
};

/** Every money field of a job check (the ones that must match to the cent). */
function money(r: JobCheckResult) {
  return {
    feesCents: r.feesCents,
    overheadCents: r.overheadCents,
    leftOverCents: r.leftOverCents,
    leftOverPerHourCents: r.leftOverPerHourCents,
    beforeOverheadPerHourCents: r.beforeOverheadPerHourCents,
    wantedPayPerHourCents: r.wantedPayPerHourCents,
    gapPerHourCents: r.gapPerHourCents,
    wantedTotalCents: r.wantedTotalCents,
    priceToHitCents: r.priceToHitCents,
  };
}

describe("computeJobCheck with whole minutes", () => {
  // The worked example (c) in minutes: 28 hours = 1,680 minutes. Same cents as the hours form:
  // $32.13 an hour left over, $899.50 left over, $45.88 before overhead, $2,576.41 to hit the rate.
  test("1,680 minutes gives worked example (c) to the cent", () => {
    const r = computeJobCheck({ ...JOB, minutes: 1680 });
    expect(r.leftOverPerHourCents).toBe(3213);
    expect(r.leftOverCents).toBe(89950);
    expect(r.beforeOverheadPerHourCents).toBe(4588);
    expect(r.priceToHitCents).toBe(257641);
    expect(money(r)).toEqual(money(computeJobCheck({ ...JOB, hours: 28 })));
    expect(r.minutes).toBe(1680);
    expect(r.hours).toBe(28);
    expect(r.working.find((s) => s.label === "Paid per hour")).toEqual({
      label: "Paid per hour",
      formula: "$899.50 / 28 h",
      value: "$32.13 an hour",
    });
  });

  // 28 h 8 min = 1,688 minutes = 28.1333... hours, kept as 1,688 / 60 all the way through.
  // Fee $1,850 x 3% = $55.50. Overhead $13.75 x 1,688 / 60 = $386.8333 -> $386.83.
  // Left over $1,850 - $55.50 - $420 - $90 - $386.83 = $897.67; x 60 / 1,688 = $31.9076 -> $31.91.
  // Before overhead $1,284.50 x 60 / 1,688 = $45.6576 -> $45.66.
  // Wanted $57.29 x 1,688 / 60 = $1,611.7587 -> $1,611.76; gap $31.91 - $57.29 = -$25.38.
  // Price to hit ($1,611.76 + $420 + $90 + $386.83) / 0.97 = $2,508.59 / 0.97 = $2,586.175 -> $2,586.18.
  test("28 h 8 min is worked exactly, with the time in words", () => {
    const r = computeJobCheck({ ...JOB, minutes: 1688 });
    expect(money(r)).toEqual({
      feesCents: 5550,
      overheadCents: 38683,
      leftOverCents: 89767,
      leftOverPerHourCents: 3191,
      beforeOverheadPerHourCents: 4566,
      wantedPayPerHourCents: 5729,
      gapPerHourCents: -2538,
      wantedTotalCents: 161176,
      priceToHitCents: 258618,
    });
    expect(r.minutes).toBe(1688);
    expect(r.hours).toBe(28.133); // for showing only; the math used 1,688 / 60
    const formulas = Object.fromEntries(r.working.map((s) => [s.label, [s.formula, s.value]]));
    expect(formulas["Overhead for the job"]).toEqual(["$13.75 an hour x 28 h 8 min", "$386.83"]);
    expect(formulas["Paid per hour"]).toEqual(["$897.67 / 28 h 8 min", "$31.91 an hour"]);
    expect(formulas["Before overhead"]).toEqual([
      "($1,850.00 - $55.50 - $420.00 - $90.00) / 28 h 8 min",
      "$45.66 an hour",
    ]);
    expect(formulas["Price that pays your rate"]).toEqual([
      "($1,611.76 wanted pay for 28 h 8 min + $420.00 + $90.00 + $386.83 overhead) / (1 - 0.03 fee)",
      "$2,586.18",
    ]);
    for (const s of r.working) expect(`${s.label}${s.formula}${s.value}`).not.toMatch(/\d\.\d+ h/);
  });

  // 45 minutes: overhead $13.75 x 0.75 = $10.3125 -> $10.31; left over $1,274.19 / 0.75 = $1,698.92.
  test("under an hour reads in minutes only", () => {
    const r = computeJobCheck({ ...JOB, minutes: 45 });
    expect(r.overheadCents).toBe(1031);
    expect(r.leftOverPerHourCents).toBe(169892);
    expect(r.working.find((s) => s.label === "Paid per hour")?.formula).toBe("$1,274.19 / 45 min");
    expect(computeJobCheck({ ...JOB, minutes: 1 }).hours).toBe(0.017);
  });

  test("the hours form is unchanged and has no minutes", () => {
    const r = computeJobCheck({ ...JOB, hours: 28 });
    expect(r.minutes).toBeNull();
    expect(r.working.find((s) => s.label === "Paid per hour")?.formula).toBe("$899.50 / 28 hours");
    // null means "not given", like the other optional fields
    expect(money(computeJobCheck({ ...JOB, hours: 28, minutes: null }))).toEqual(money(r));
    expect(money(computeJobCheck({ ...JOB, hours: null, minutes: 1680 }))).toEqual(money(r));
  });

  test("exactly one of hours or minutes", () => {
    expectCode(
      () => computeJobCheck({ ...JOB, hours: 28, minutes: 1680 }),
      "INVALID_INPUT",
      "minutes",
    );
    expectCode(() => computeJobCheck({ ...JOB } as JobCheckInput), "MISSING_FIELD", "hours");
    expectCode(
      () => computeJobCheck({ ...JOB, hours: null, minutes: null }),
      "MISSING_FIELD",
      "hours",
    );
  });

  test("bad minutes", () => {
    expectCode(() => computeJobCheck({ ...JOB, minutes: 0 }), "ZERO_HOURS", "minutes");
    expectCode(() => computeJobCheck({ ...JOB, minutes: 90.5 }), "INVALID_INPUT", "minutes");
    expectCode(() => computeJobCheck({ ...JOB, minutes: -5 }), "NEGATIVE_NUMBER", "minutes");
    expectCode(() => computeJobCheck({ ...JOB, minutes: NaN }), "NOT_A_NUMBER", "minutes");
    expectCode(
      () => computeJobCheck({ ...JOB, minutes: "90" as unknown as number }),
      "NOT_A_NUMBER",
      "minutes",
    );
    // At most 1,000,000 hours, the same limit as the hours form.
    expect(computeJobCheck({ ...JOB, minutes: 60_000_000 }).hours).toBe(1_000_000);
    expectCode(() => computeJobCheck({ ...JOB, minutes: 60_000_001 }), "OUT_OF_RANGE", "minutes");
  });

  test("any input: minutes that are exact hours to 3 places give the hours form to the cent", () => {
    const rng = seeded(61);
    for (let i = 0; i < 3000; i++) {
      // A multiple of 3 minutes is a whole number of thousandths of an hour (3 / 60 = 0.05).
      const minutes = 3 * int(rng, 1, int(rng, 0, 1) ? 40 : 40000);
      const input = {
        priceCents: int(rng, 0, 1_000_000),
        materialsCents: int(rng, 0, 300000),
        otherCostsCents: int(rng, 0, 100000),
        cardFeePercent: int(rng, 0, 4) === 0 ? 100 : int(rng, 0, 1000) / 100,
        overheadPerHourCents: int(rng, 0, 3) === 0 ? null : int(rng, 0, 5000),
        wantedPayPerHourCents: int(rng, 0, 3) === 0 ? null : int(rng, 0, 15000),
      };
      const byMinutes = computeJobCheck({ ...input, minutes });
      const byHours = computeJobCheck({ ...input, hours: minutes / 60 });
      expect(money(byMinutes)).toEqual(money(byHours));
      expect(byMinutes.hours).toBe(byHours.hours);
    }
  });

  // Exact checks that a step's formula gives its value, reading the time back from its words.
  function frac(text: string): [bigint, bigint] {
    const [whole = "0", part = ""] = text.replace(/[$,]/g, "").split(".");
    return [BigInt(whole + part), 10n ** BigInt(part.length)];
  }
  function cents(text: string): bigint {
    const neg = text.startsWith("-");
    const [n, d] = frac(neg ? text.slice(1) : text);
    return ((neg ? -1n : 1n) * (n * 100n)) / d;
  }
  /** "28 h 8 min", "28 h" or "45 min" as minutes. */
  function minutesOf(text: string): bigint {
    const m = /^(?:([\d,]+) h)? ?(?:([\d,]+) min)?$/.exec(text);
    if (!m || (!m[1] && !m[2])) throw new Error(`not a time: ${text}`);
    return BigInt((m[1] ?? "0").replace(/,/g, "")) * 60n + BigInt((m[2] ?? "0").replace(/,/g, ""));
  }
  function roundHalfAway(n: bigint, d: bigint): bigint {
    const neg = n < 0n;
    const a = neg ? -n : n;
    const q = a / d + ((a % d) * 2n >= d ? 1n : 0n);
    return neg ? -q : q;
  }

  test("any input: each step's formula gives its value", () => {
    const rng = seeded(62);
    for (let i = 0; i < 3000; i++) {
      const minutes = int(rng, 1, int(rng, 0, 1) ? 90 : 200000);
      const r = computeJobCheck({
        priceCents: int(rng, 0, 1_000_000),
        materialsCents: int(rng, 0, 300000),
        otherCostsCents: int(rng, 0, 100000),
        cardFeePercent: int(rng, 0, 1000) / 100,
        overheadPerHourCents: int(rng, 0, 5000),
        wantedPayPerHourCents: int(rng, 0, 15000),
        minutes,
      });
      const step = (label: string) => r.working.find((s) => s.label === label)!;
      const ovh = /^(\S+) an hour x (.+)$/.exec(step("Overhead for the job").formula)!;
      expect(minutesOf(ovh[2]!)).toBe(BigInt(minutes));
      expect(roundHalfAway(cents(ovh[1]!) * BigInt(minutes), 60n)).toBe(
        cents(step("Overhead for the job").value),
      );
      const paid = /^(\S+) \/ (.+)$/.exec(step("Paid per hour").formula)!;
      expect(roundHalfAway(cents(paid[1]!) * 60n, minutesOf(paid[2]!))).toBe(
        cents(step("Paid per hour").value.split(" ")[0]!),
      );
      const before = /^\((\S+) - (\S+) - (\S+) - (\S+)\) \/ (.+)$/.exec(
        step("Before overhead").formula,
      )!;
      const left = cents(before[1]!) - cents(before[2]!) - cents(before[3]!) - cents(before[4]!);
      expect(roundHalfAway(left * 60n, minutesOf(before[5]!))).toBe(
        cents(step("Before overhead").value.split(" ")[0]!),
      );
      const hit =
        /^\((\S+) wanted pay for (.+) \+ (\S+) \+ (\S+) \+ (\S+) overhead\) \/ \(1 - (\S+) fee\)$/.exec(
          step("Price that pays your rate").formula,
        )!;
      expect(minutesOf(hit[2]!)).toBe(BigInt(minutes));
      expect(roundHalfAway(BigInt(r.wantedPayPerHourCents!) * BigInt(minutes), 60n)).toBe(
        cents(hit[1]!),
      );
      const [fn, fd] = frac(hit[6]!);
      const sum = cents(hit[1]!) + cents(hit[3]!) + cents(hit[4]!) + cents(hit[5]!);
      expect(roundHalfAway(sum * fd, fd - fn)).toBe(cents(step("Price that pays your rate").value));
    }
  });
});

describe("sumCents", () => {
  test("adds whole cents", () => {
    expect(sumCents([])).toBe(0);
    expect(sumCents([12550, 4000, 0, 99])).toBe(16649);
    expect(sumCents([-0])).toBe(0);
    expect(Object.is(sumCents([-0, -0]), -0)).toBe(false);
    expect(sumCents([MAX_INPUT_CENTS - 1, 1])).toBe(MAX_INPUT_CENTS);
    const list = [100, 200];
    sumCents(list);
    expect(list).toEqual([100, 200]);
  });
  test("each amount is checked like any other money input", () => {
    expectCode(() => sumCents([100, 1.5]), "NON_INTEGER_CENTS", "values[1]");
    expectCode(() => sumCents([-1]), "NEGATIVE_MONEY", "values[0]");
    expectCode(() => sumCents([NaN]), "NOT_A_NUMBER", "values[0]");
    expectCode(() => sumCents([Infinity]), "NOT_A_NUMBER", "values[0]");
    expectCode(() => sumCents(["100" as unknown as number]), "NOT_A_NUMBER", "values[0]");
    expectCode(() => sumCents([MAX_INPUT_CENTS + 1]), "MONEY_TOO_LARGE", "values[0]");
    const holey: number[] = [1];
    holey[2] = 3;
    expectCode(() => sumCents(holey), "MISSING_FIELD", "values[1]");
    expectCode(() => sumCents([1, null as unknown as number]), "MISSING_FIELD", "values[1]");
    expectCode(() => sumCents(null as unknown as number[]), "MISSING_FIELD", "values");
    expectCode(() => sumCents(5 as unknown as number[]), "INVALID_INPUT", "values");
  });
  // A total over $1,000,000,000.00 could not be passed to any other engine function.
  test("a total over $1,000,000,000.00 is refused", () => {
    expectCode(() => sumCents([MAX_INPUT_CENTS, 1]), "MONEY_TOO_LARGE", "values");
    expectCode(
      () => sumCents(Array.from({ length: 100_000 }, () => MAX_INPUT_CENTS)),
      "MONEY_TOO_LARGE",
      "values",
    );
  });
});
