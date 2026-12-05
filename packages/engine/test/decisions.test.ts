// Follow-ups to the review, decided by the main chat on 2026-12-05 (engine 1.0.1).
// Each test failed before its change.
import { describe, expect, test } from "vitest";
import {
  applyMultipliers,
  canonicalizeQuote,
  computeCloseout,
  computeJobCheck,
  computeQuote,
  ENGINE_VERSION,
  EngineError,
  MAX_INPUT_CENTS,
  suggestMultipliers,
  type ClosedJob,
  type EngineErrorCode,
  type QuoteInput,
  type SuggestOptions,
} from "../src/index";
import { int, randomJobs, seeded } from "./support/random";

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

function job(id: string, quoted: number, actual?: number): ClosedJob {
  return {
    id,
    quotedMinutesByStage: { sanding: quoted },
    actualMinutesByStage: actual === undefined ? {} : { sanding: actual },
  };
}

describe("1. a stage with no time logged does not drag a suggestion down", () => {
  // Three jobs quoted 100 minutes of sanding. A logged 120; B logged 0; C logged nothing.
  // Before: ratios 1.2, 0, 0, median 0, held to 0.5: "quote half the sanding". Bad advice.
  // Now: B and C are left out, so only A has data: too few jobs, no suggestion.
  test("forgot to log sanding on two of three jobs: no suggestion", () => {
    const r = suggestMultipliers([job("A", 100, 120), job("B", 100, 0), job("C", 100)]);
    expect(r.suggestions).toEqual([]);
    expect(r.tooFewJobs).toEqual([
      { stage: "sanding", jobIds: ["A"], jobCount: 1, skippedJobIds: ["B", "C"] },
    ]);
    expect(r.working.find((s) => s.label === "sanding multiplier")).toEqual({
      label: "sanding multiplier",
      formula:
        "only 1 of the 3 jobs needed have this stage (A); left out because no time was logged: B, C",
      value: "no suggestion yet",
    });
  });

  // Five jobs: A 120/100 = 1.2, B 110/100 = 1.1, C 0 logged, D 130/100 = 1.3, E nothing.
  // Before: 0, 0, 1.1, 1.2, 1.3, middle one 1.1. Now: 1.1, 1.2, 1.3, middle one 1.2.
  test("the jobs with time logged give the median, the others are named", () => {
    const r = suggestMultipliers([
      job("A", 100, 120),
      job("B", 100, 110),
      job("C", 100, 0),
      job("D", 100, 130),
      job("E", 100),
    ]);
    expect(r.suggestions).toEqual([
      {
        stage: "sanding",
        multiplier: 1.2,
        medianRatio: 1.2,
        clamped: false,
        jobIds: ["A", "B", "D"],
        ratios: [1.2, 1.1, 1.3],
        skippedJobIds: ["C", "E"],

        inUse: 1,
        worthOffering: true,
      },
    ]);
    expect(r.tooFewJobs).toEqual([]);
    expect(r.working.find((s) => s.label === "sanding multiplier")?.formula).toBe(
      "actual / quoted minutes on 3 jobs (A, B, D), smallest to largest: 1.1, 1.2, 1.3; the middle one; left out because no time was logged: C, E",
    );
  });

  test("with nothing left out the list is empty and the working is as before", () => {
    const r = suggestMultipliers([job("A", 100, 120), job("B", 100, 110), job("C", 100, 130)]);
    expect(r.suggestions[0]?.skippedJobIds).toEqual([]);
    expect(r.working.find((s) => s.label === "sanding multiplier")?.formula).toBe(
      "actual / quoted minutes on 3 jobs (A, B, C), smallest to largest: 1.1, 1.2, 1.3; the middle one",
    );
  });

  test("a stage nobody logged time on is listed with no jobs", () => {
    const r = suggestMultipliers([job("A", 100, 0), job("B", 100), job("C", 100)]);
    expect(r.tooFewJobs).toEqual([
      { stage: "sanding", jobIds: [], jobCount: 0, skippedJobIds: ["A", "B", "C"] },
    ]);
  });

  test("a job that did not quote the stage is not counted as left out", () => {
    const r = suggestMultipliers([
      job("A", 100, 120),
      job("B", 100, 110),
      job("C", 100, 130),
      { id: "D", quotedMinutesByStage: { sanding: 0 }, actualMinutesByStage: { sanding: 50 } },
      { id: "E", quotedMinutesByStage: {}, actualMinutesByStage: { sanding: 50 } },
    ]);
    expect(r.suggestions[0]).toMatchObject({ jobIds: ["A", "B", "C"], skippedJobIds: [] });
  });

  test("applyMultipliers still takes the suggestions as they are", () => {
    const r = suggestMultipliers([job("A", 100, 120), job("B", 100, 0), job("C", 100, 120)], {
      minJobs: 2,
    });
    expect(r.suggestions[0]).toMatchObject({ multiplier: 1.2, skippedJobIds: ["B"] });
    expect(applyMultipliers([{ id: "l", stage: "sanding", minutes: 300 }], r.suggestions)).toEqual([
      { id: "l", stage: "sanding", minutes: 360 },
    ]);
  });

  test("any input: only jobs that logged time are used, and every other job that quoted the stage is named", () => {
    const rng = seeded(51);
    for (let i = 0; i < 2000; i++) {
      const jobs = randomJobs(rng);
      const r = suggestMultipliers(jobs, { minJobs: int(rng, 1, 4) });
      for (const s of [...r.suggestions, ...r.tooFewJobs]) {
        const quoted = jobs
          .filter((j) => (j.quotedMinutesByStage[s.stage] ?? 0) > 0)
          .map((j) => j.id);
        const logged = quoted.filter((id) => {
          const j = jobs.find((x) => x.id === id)!;
          return (j.actualMinutesByStage[s.stage] ?? 0) > 0;
        });
        expect(s.jobIds).toEqual(logged);
        expect(s.skippedJobIds).toEqual(quoted.filter((id) => !logged.includes(id)));
      }
      // (jobIds are exactly the jobs that logged time, so no job behind a ratio logged 0.)
      for (const s of r.suggestions) expect(s.ratios).toHaveLength(s.jobIds.length);
      for (const s of r.tooFewJobs) expect(s.jobCount).toBe(s.jobIds.length);
    }
  });
});

describe("2. every bad suggestion option throws INVALID_OPTION, pointing at the option", () => {
  const jobs = [job("A", 100, 120)];
  test.each([
    ["minJobs a fraction", { minJobs: 2.5 }, "options.minJobs"],
    ["minJobs below zero", { minJobs: -1 }, "options.minJobs"],
    ["minJobs zero", { minJobs: 0 }, "options.minJobs"],
    ["minJobs null", { minJobs: null }, "options.minJobs"],
    ["minJobs text", { minJobs: "3" }, "options.minJobs"],
    ["minJobs NaN", { minJobs: NaN }, "options.minJobs"],
    ["minJobs too many", { minJobs: 1_000_001 }, "options.minJobs"],
    ["minMultiplier below zero", { minMultiplier: -1 }, "options.minMultiplier"],
    ["minMultiplier null", { minMultiplier: null }, "options.minMultiplier"],
    ["minMultiplier text", { minMultiplier: "0.5" }, "options.minMultiplier"],
    ["minMultiplier Infinity", { minMultiplier: Infinity }, "options.minMultiplier"],
    ["minMultiplier 4 places", { minMultiplier: 0.5001 }, "options.minMultiplier"],
    ["maxMultiplier below zero", { maxMultiplier: -3 }, "options.maxMultiplier"],
    ["maxMultiplier null", { maxMultiplier: null }, "options.maxMultiplier"],
    ["maxMultiplier text", { maxMultiplier: "3" }, "options.maxMultiplier"],
    ["maxMultiplier over 1,000", { maxMultiplier: 1001 }, "options.maxMultiplier"],
    ["min above max", { minMultiplier: 2, maxMultiplier: 1 }, "options.minMultiplier"],
    ["kind not text", { kind: 5 }, "options.kind"],
    ["options not an object", "fast", "options"],
    ["options a list", [], "options"],
  ] as [string, unknown, string][])("%s", (_name, options, field) => {
    expectCode(() => suggestMultipliers(jobs, options as SuggestOptions), "INVALID_OPTION", field);
  });
  test("good options still work, and options left out or null mean the defaults", () => {
    expect(
      suggestMultipliers(jobs, { minJobs: 1, minMultiplier: 0, maxMultiplier: 1000 }),
    ).toMatchObject({ minJobs: 1, minMultiplier: 0, maxMultiplier: 1000 });
    expect(suggestMultipliers(jobs, null as unknown as SuggestOptions).minJobs).toBe(3);
    expect(suggestMultipliers(jobs, { kind: undefined }).kind).toBeNull();
  });
});

describe("3. a quote's price can always be closed out", () => {
  const base: QuoteInput = {
    shopRateCents: 0,
    materials: [],
    labour: [],
    extras: [],
    marginPercent: 0,
    finalRounding: "none",
  };
  // Cost $700,000,000.00 at 50% margin: $700,000,000 / 0.5 = $1,400,000,000.00, over the
  // $1,000,000,000.00 that computeCloseout and computeJobCheck accept as a price.
  const tooBig: QuoteInput = {
    ...base,
    extras: [{ id: "e", name: "Big job", amountCents: 70_000_000_000 }],
    marginPercent: 50,
  };
  test("a price over $1,000,000,000.00 is refused", () => {
    expectCode(() => computeQuote(tooBig), "MONEY_TOO_LARGE", "price");
    expectCode(() => canonicalizeQuote(tooBig), "MONEY_TOO_LARGE", "price");
  });
  test("exactly $1,000,000,000.00 is allowed, one cent more is not", () => {
    const top = computeQuote({
      ...base,
      extras: [{ id: "e", name: "x", amountCents: MAX_INPUT_CENTS }],
    });
    expect(top.priceCents).toBe(MAX_INPUT_CENTS);
    expectCode(
      () =>
        computeQuote({
          ...base,
          extras: [
            { id: "e", name: "x", amountCents: MAX_INPUT_CENTS },
            { id: "f", name: "y", amountCents: 1 },
          ],
        }),
      "MONEY_TOO_LARGE",
      "price",
    );
  });
  // $999,999,999.01 rounded up to the next $5 is $1,000,000,000.00 (allowed); rounded up from
  // $999,999,999.01 at 0.01% margin it is over (refused). The limit is on the final price.
  test("the limit is on the price after the final rounding", () => {
    const near = { ...base, extras: [{ id: "e", name: "x", amountCents: 99_999_999_901 }] };
    expect(computeQuote({ ...near, finalRounding: "five_dollars" }).priceCents).toBe(
      MAX_INPUT_CENTS,
    );
    expectCode(
      () => computeQuote({ ...near, marginPercent: 0.01, finalRounding: "dollar" }),
      "MONEY_TOO_LARGE",
      "price",
    );
  });
  test("so any price a quote gives is accepted by the close-out and the job check", () => {
    const top = computeQuote({
      ...base,
      extras: [{ id: "e", name: "x", amountCents: 50_000_000_000 }],
      marginPercent: 50,
      finalRounding: "five_dollars",
    });
    expect(top.priceCents).toBe(MAX_INPUT_CENTS);
    expect(
      computeCloseout({
        priceCents: top.priceCents,
        quotedMinutesByStage: {},
        quotedMaterialsCents: top.materialsSubtotalCents,
        quotedExtrasCents: top.extrasSubtotalCents,
        actualMinutesByStage: {},
        actualMaterialsCents: 0,
        actualExtrasCents: 0,
      }).materialsGapCents,
    ).toBe(0);
    expect(
      computeJobCheck({
        priceCents: top.priceCents,
        materialsCents: 0,
        otherCostsCents: 0,
        cardFeePercent: 0,
        hours: 1,
      }).leftOverCents,
    ).toBe(MAX_INPUT_CENTS);
  });
});

describe("the engine version", () => {
  test("moved on from 1.0.1 (suggestion results changed then) to 1.1.0 (lessons-hold.test.ts)", () => {
    expect(ENGINE_VERSION).toBe("1.1.0");
  });
});
