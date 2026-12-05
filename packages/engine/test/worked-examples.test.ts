// Worked examples with known answers. Every number is worked out by hand in the
// comment above its test, so a person can check it with a pencil.
import { describe, expect, test } from "vitest";
import {
  applyMultipliers,
  computeCloseout,
  computeJobCheck,
  computeQuote,
  computeShopRate,
  marginFromMarkup,
  priceFromCostAndMarkup,
  suggestMultipliers,
  type ClosedJob,
  type QuoteInput,
} from "../src/index";

const NO_DASHES = /[\u2013\u2014]/;

// (a) Shop rate.
// Overhead $1,100.00 a month x 12 = $13,200.00 a year.
// Pay wanted $55,000.00 a year, no helper wages.
// Billable hours = 48 weeks x 40 hours x 50% = 960 hours.
// Shop rate = ($13,200 + $55,000) / 960 = $68,200 / 960 = $71.041666... -> $71.04.
// Overhead per hour = $13,200 / 960 = $13.75 exactly.
// Pay per hour = $71.04 - $13.75 = $57.29.
const SHOP_RATE_INPUT = {
  overheadLines: [
    { id: "rent", name: "Rent", monthlyCents: 80000 },
    { id: "power", name: "Power", monthlyCents: 15000 },
    { id: "insurance", name: "Insurance", monthlyCents: 10000 },
    { id: "tools", name: "Tool upkeep", monthlyCents: 5000 },
  ],
  payWantedYearCents: 5_500_000,
  weeksPerYear: 48,
  hoursPerWeek: 40,
  billablePercent: 50,
};

describe("(a) shop rate: $1,100 a month, $55,000 pay, 48 x 40 x 50%", () => {
  const r = computeShopRate(SHOP_RATE_INPUT);
  test("the numbers", () => {
    expect(r.monthlyOverheadCents).toBe(110000);
    expect(r.yearlyOverheadCents).toBe(1_320_000);
    expect(r.billableHoursPerYear).toBe(960);
    expect(r.rateCents).toBe(7104);
    expect(r.overheadPerHourCents).toBe(1375);
    expect(r.payPerHourCents).toBe(5729);
    expect(r.helperWagesPerHourCents).toBe(0);
    expect(r.overheadPerHourCents + r.payPerHourCents).toBe(r.rateCents);
  });
  test("the working reads plainly", () => {
    expect(r.working.find((s) => s.label === "Shop rate")).toEqual({
      label: "Shop rate",
      formula: "($13,200.00 overhead + $55,000.00 pay) / 960 hours",
      value: "$71.04 an hour",
    });
    expect(r.working[0]).toEqual({
      label: "Overhead each month",
      formula: "$800.00 Rent + $150.00 Power + $100.00 Insurance + $50.00 Tool upkeep",
      value: "$1,100.00",
    });
    expect(r.working.find((s) => s.label === "Billable hours a year")?.formula).toBe(
      "48 weeks x 40 hours x 50% billable",
    );
    for (const s of r.working) expect(`${s.label}${s.formula}${s.value}`).not.toMatch(NO_DASHES);
  });

  // With a helper: ($13,200 + $55,000 + $12,000) / 960 = $80,200 / 960 = $83.541666... -> $83.54.
  // Helper wages per hour = $12,000 / 960 = $12.50. Pay per hour = $83.54 - $13.75 - $12.50 = $57.29.
  test("with helper wages", () => {
    const h = computeShopRate({ ...SHOP_RATE_INPUT, helperWagesYearCents: 1_200_000 });
    expect(h.rateCents).toBe(8354);
    expect(h.helperWagesPerHourCents).toBe(1250);
    expect(h.payPerHourCents).toBe(5729);
    expect(h.working.find((s) => s.label === "Shop rate")?.formula).toBe(
      "($13,200.00 overhead + $55,000.00 pay + $12,000.00 helper wages) / 960 hours",
    );
  });
});

// (b) Cost $600.00 at 30% markup.
// Price = $600 x 1.30 = $780.00. Profit = $780 - $600 = $180.00.
// Margin = $180 / $780 = 0.230769... = 23.08% (23.1% to one place).
describe("(b) cost $600 at 30% markup", () => {
  test("price, profit and margin", () => {
    const r = priceFromCostAndMarkup(60000, 30);
    expect(r.priceCents).toBe(78000);
    expect(r.profitCents).toBe(18000);
    expect(r.marginPercent).toBe(23.08);
    expect(r.marginPercent?.toFixed(1)).toBe("23.1");
    expect(r.markupPercent).toBe(30);
    expect(marginFromMarkup(30)).toBe(23.08);
    expect(r.working[0]).toEqual({
      label: "Price at 30% markup",
      formula: "$600.00 x (1 + 0.3)",
      value: "$780.00",
    });
  });
});

// (c) The finished job, at the shop rate from (a): overhead $13.75 an hour, pay $57.29 an hour.
// Card fee = $1,850.00 x 3% = $55.50.
// Overhead for the job = $13.75 x 28 = $385.00.
// Left over = $1,850.00 - $55.50 - $420.00 - $90.00 - $385.00 = $899.50.
// Paid per hour = $899.50 / 28 = $32.125 -> $32.13 (half up).
// Before overhead = ($1,850.00 - $55.50 - $420.00 - $90.00) / 28 = $1,284.50 / 28 = $45.875 -> $45.88.
// Wanted pay for 28 hours = $57.29 x 28 = $1,604.12.
// Price that pays the $71.04 rate = ($1,604.12 + $420 + $90 + $385) / (1 - 0.03)
//   = $2,499.12 / 0.97 = $2,576.412... -> $2,576.41.
// Gap = $32.13 - $57.29 = -$25.16 an hour.
describe("(c) finished job: $1,850, $420 materials, $90 other, 3% fee, 28 hours", () => {
  const rate = computeShopRate(SHOP_RATE_INPUT);
  const r = computeJobCheck({
    priceCents: 185000,
    materialsCents: 42000,
    otherCostsCents: 9000,
    cardFeePercent: 3,
    hours: 28,
    shopRate: rate,
  });
  test("the numbers", () => {
    expect(r.feesCents).toBe(5550);
    expect(r.overheadCents).toBe(38500);
    expect(r.leftOverCents).toBe(89950);
    expect(r.leftOverPerHourCents).toBe(3213);
    expect(r.beforeOverheadPerHourCents).toBe(4588);
    expect(r.wantedPayPerHourCents).toBe(5729);
    expect(r.wantedTotalCents).toBe(160412);
    expect(r.priceToHitCents).toBe(257641);
    expect(r.gapPerHourCents).toBe(-2516);
  });
  test("the working", () => {
    expect(r.working.map((s) => s.value)).toEqual([
      "$55.50",
      "$385.00",
      "$899.50",
      "$32.13 an hour",
      "$45.88 an hour",
      "-$25.16 an hour",
      "$2,576.41",
    ]);
    expect(r.working[6]?.formula).toBe(
      "($1,604.12 wanted pay for 28 hours + $420.00 + $90.00 + $385.00 overhead) / (1 - 0.03 fee)",
    );
  });
  test("with no shop rate there is no comparison and no overhead", () => {
    const bare = computeJobCheck({
      priceCents: 185000,
      materialsCents: 42000,
      otherCostsCents: 9000,
      cardFeePercent: 3,
      hours: 28,
    });
    // ($1,850 - $55.50 - $420 - $90) / 28 = $1,284.50 / 28 = $45.875 -> $45.88
    expect(bare.leftOverPerHourCents).toBe(4588);
    expect(bare.priceToHitCents).toBeNull();
    expect(bare.wantedPayPerHourCents).toBeNull();
  });
});

// (d) A walnut dining table, shop rate $71.04 (7,104 cents an hour; 7,104 / 60 = 118.4 cents a minute).
//
// Materials (quantity x unit cost x (1 + waste)):
//   8/4 walnut      42.5 bd ft  x $14.00 x 1.20 = $595.00 x 1.20      = $714.00
//   4/4 walnut      12.25 bd ft x $11.50 x 1.15 = $140.875 x 1.15     = $162.00625 -> $162.01
//   Table fasteners 8 each      x $0.85         =                       $6.80
//   Hardwax oil     1.5 each    x $32.99 x 1.10 = $49.485 x 1.10      = $54.4335 -> $54.43
//   Template ply    8 sq ft     x $2.25         =                       $18.00
//   Materials = 714.00 + 162.01 + 6.80 + 54.43 + 18.00                 = $955.24
//
// Labour (minutes x 118.4 cents):
//   design   90 min  -> 10,656 cents     = $106.56
//   milling  300 min -> 35,520 cents     = $355.20
//   joinery  720 min -> 85,248 cents     = $852.48
//   sanding  333 min -> 39,427.2 cents   -> $394.27
//   finish   245 min -> 29,008 cents     = $290.08
//   Labour = 106.56 + 355.20 + 852.48 + 394.27 + 290.08                = $1,998.59
//
// Extras: delivery $150.00.
// Cost = 955.24 + 1,998.59 + 150.00                                     = $3,103.83
// Price at 35% margin = 3,103.83 / 0.65 = 4,775.1230... -> $4,775.12
// Rounded up to the next $5                                             = $4,780.00 (+$4.88)
// Profit = 4,780.00 - 3,103.83                                          = $1,676.17
// Margin = 1,676.17 / 4,780.00 = 35.066% -> 35.07%
// Markup = 1,676.17 / 3,103.83 = 54.003% -> 54.00%
// Deposit 50% of 4,780.00 = $2,390.00, balance $2,390.00.
const TABLE_QUOTE: QuoteInput = {
  shopRateCents: 7104,
  materials: [
    {
      id: "m1",
      name: "8/4 walnut",
      quantity: 42.5,
      unit: "board_foot",
      unitCostCents: 1400,
      wastePercent: 20,
    },
    {
      id: "m2",
      name: "4/4 walnut",
      quantity: 12.25,
      unit: "board_foot",
      unitCostCents: 1150,
      wastePercent: 15,
    },
    { id: "m3", name: "Table fasteners", quantity: 8, unit: "each", unitCostCents: 85 },
    {
      id: "m4",
      name: "Hardwax oil",
      quantity: 1.5,
      unit: "each",
      unitCostCents: 3299,
      wastePercent: 10,
    },
    {
      id: "m5",
      name: "Template ply",
      quantity: 8,
      unit: "square_foot",
      unitCostCents: 225,
      wastePercent: 0,
    },
  ],
  labour: [
    { id: "l1", stage: "design", minutes: 90 },
    { id: "l2", stage: "milling", minutes: 300 },
    { id: "l3", stage: "joinery", minutes: 720 },
    { id: "l4", stage: "sanding", minutes: 333 },
    { id: "l5", stage: "finish", minutes: 245 },
  ],
  extras: [{ id: "e1", name: "Delivery", amountCents: 15000 }],
  marginPercent: 35,
  finalRounding: "five_dollars",
  depositPercent: 50,
};

describe("(d) walnut dining table quote", () => {
  const r = computeQuote(TABLE_QUOTE);
  test("every line", () => {
    expect(r.materials.map((m) => m.totalCents)).toEqual([71400, 16201, 680, 5443, 1800]);
    expect(r.labour.map((l) => l.totalCents)).toEqual([10656, 35520, 85248, 39427, 29008]);
    expect(r.extras.map((e) => e.totalCents)).toEqual([15000]);
  });
  test("subtotals, cost, price, rounding, profit", () => {
    expect(r.materialsSubtotalCents).toBe(95524);
    expect(r.labourSubtotalCents).toBe(199859);
    expect(r.extrasSubtotalCents).toBe(15000);
    expect(r.costCents).toBe(310383);
    expect(r.priceBeforeRoundingCents).toBe(477512);
    expect(r.roundingCents).toBe(488);
    expect(r.priceCents).toBe(478000);
    expect(r.profitCents).toBe(167617);
    expect(r.trueMarginPercent).toBe(35.07);
    expect(r.trueMarkupPercent).toBe(54);
    expect(r.depositCents).toBe(239000);
    expect(r.balanceCents).toBe(239000);
    expect(r.labourMinutes).toBe(1688);
    expect(r.engineVersion).toBe("1.1.0");
  });
  test("labour by stage keeps the shop order", () => {
    expect(r.labourByStage.map((s) => [s.stage, s.minutes, s.totalCents])).toEqual([
      ["design", 90, 10656],
      ["milling", 300, 35520],
      ["joinery", 720, 85248],
      ["sanding", 333, 39427],
      ["finish", 245, 29008],
    ]);
  });
  test("the working", () => {
    const byLabel = (label: string) => r.working.find((s) => s.label === label);
    expect(byLabel("8/4 walnut (material)")).toEqual({
      label: "8/4 walnut (material)",
      formula: "42.5 board feet x $14.00 a unit x (1 + 20% waste)",
      value: "$714.00",
    });
    expect(byLabel("Table fasteners (material)")?.formula).toBe("8 x $0.85");
    expect(byLabel("sanding (labour)")).toEqual({
      label: "sanding (labour)",
      formula: "333 minutes / 60 x $71.04 an hour",
      value: "$394.27",
    });
    expect(byLabel("Job cost")?.formula).toBe(
      "$955.24 materials + $1,998.59 labour + $150.00 extras",
    );
    expect(byLabel("Price at 35% margin")).toEqual({
      label: "Price at 35% margin",
      formula: "$3,103.83 / (1 - 0.35)",
      value: "$4,775.12",
    });
    expect(byLabel("Rounded up to the next $5")).toEqual({
      label: "Rounded up to the next $5",
      formula: "$4,775.12 up to the next $5",
      value: "$4,780.00",
    });
    expect(byLabel("Deposit")?.value).toBe("$2,390.00");
    for (const s of r.working) expect(`${s.label}${s.formula}${s.value}`).not.toMatch(NO_DASHES);
  });
  // Rounding to the dollar: 4,775.123... -> $4,776.00. With none: $4,775.12, margin 3,103.83 / ... :
  // profit 4,775.12 - 3,103.83 = 1,671.29; 1,671.29 / 4,775.12 = 34.99995...% -> 35.00%.
  test("other final roundings", () => {
    expect(computeQuote({ ...TABLE_QUOTE, finalRounding: "dollar" }).priceCents).toBe(477600);
    const none = computeQuote({ ...TABLE_QUOTE, finalRounding: "none", depositPercent: null });
    expect(none.priceCents).toBe(477512);
    expect(none.roundingCents).toBe(0);
    expect(none.trueMarginPercent).toBe(35);
    expect(none.depositCents).toBeNull();
    expect(none.working.some((s) => s.label.startsWith("Rounded"))).toBe(false);
  });
});

// (e) Close-out of the same table, charged $4,780.00.
// Stage        quoted   actual   difference   actual / quoted
// design         90       75        -15        0.8333 -> 0.833
// milling       300      300          0        1
// joinery       720      900       +180        1.25        (ran over)
// sanding       333      333          0        1
// finish        245      330        +85        1.3469 -> 1.347 (ran over)
// Total        1,688    1,938       +250 minutes = 4.1667 -> 4.17 hours
// Hours: 1,688 / 60 = 28.133 -> 28.13 quoted; 1,938 / 60 = 32.3 actual.
// Materials: $1,012.50 actual - $955.24 quoted = +$57.26. Extras: $150 - $150 = $0.
// Profit per hour, actual = ($4,780.00 - $1,012.50 - $150.00) / 32.3 hours
//   = $3,617.50 / 32.3 = $111.9969... -> $112.00.
// As quoted = ($4,780.00 - $955.24 - $150.00) / 28.1333 hours = $3,674.76 / 28.1333 = $130.6194 -> $130.62.
describe("(e) close-out of the table, two stages ran over", () => {
  const r = computeCloseout({
    priceCents: 478000,
    quotedMinutesByStage: { design: 90, milling: 300, joinery: 720, sanding: 333, finish: 245 },
    quotedMaterialsCents: 95524,
    quotedExtrasCents: 15000,
    actualMinutesByStage: { design: 75, milling: 300, joinery: 900, sanding: 333, finish: 330 },
    actualMaterialsCents: 101250,
    actualExtrasCents: 15000,
  });
  test("gap by stage", () => {
    expect(r.stages).toEqual([
      {
        stage: "design",
        quotedMinutes: 90,
        actualMinutes: 75,
        differenceMinutes: -15,
        ratio: 0.833,
      },
      { stage: "milling", quotedMinutes: 300, actualMinutes: 300, differenceMinutes: 0, ratio: 1 },
      {
        stage: "joinery",
        quotedMinutes: 720,
        actualMinutes: 900,
        differenceMinutes: 180,
        ratio: 1.25,
      },
      { stage: "sanding", quotedMinutes: 333, actualMinutes: 333, differenceMinutes: 0, ratio: 1 },
      {
        stage: "finish",
        quotedMinutes: 245,
        actualMinutes: 330,
        differenceMinutes: 85,
        ratio: 1.347,
      },
    ]);
  });
  test("totals, materials and profit per hour", () => {
    expect(r.totalQuotedMinutes).toBe(1688);
    expect(r.totalActualMinutes).toBe(1938);
    expect(r.differenceMinutes).toBe(250);
    expect(r.quotedHours).toBe(28.13);
    expect(r.actualHours).toBe(32.3);
    expect(r.differenceHours).toBe(4.17);
    expect(r.materialsGapCents).toBe(5726);
    expect(r.extrasGapCents).toBe(0);
    expect(r.profitPerHourCents).toBe(11200);
    expect(r.quotedProfitPerHourCents).toBe(13062);
  });
  test("the working", () => {
    const joinery = r.working.find((s) => s.label === "joinery time");
    expect(joinery).toEqual({
      label: "joinery time",
      formula: "900 actual - 720 quoted minutes",
      value: "+180 minutes (1.25 times the quote)",
    });
    expect(r.working.find((s) => s.label === "Profit per hour, actual")).toEqual({
      label: "Profit per hour, actual",
      formula: "($4,780.00 price - $1,012.50 materials - $150.00 extras) / 32.3 hours",
      value: "$112.00 an hour",
    });
    for (const s of r.working) expect(`${s.label}${s.formula}${s.value}`).not.toMatch(NO_DASHES);
  });
  test("a stage only in the actual minutes is listed last, with no ratio", () => {
    const extra = computeCloseout({
      priceCents: 100000,
      quotedMinutesByStage: { joinery: 60 },
      quotedMaterialsCents: 0,
      quotedExtrasCents: 0,
      actualMinutesByStage: { repair: 30, joinery: 60 },
      actualMaterialsCents: 0,
      actualExtrasCents: 0,
    });
    expect(extra.stages.map((s) => [s.stage, s.ratio])).toEqual([
      ["joinery", 1],
      ["repair", null],
    ]);
    // $1,000 / 1.5 hours = $666.666... -> $666.67
    expect(extra.profitPerHourCents).toBe(66667);
  });
});

// (f) Suggestions from four made-up closed dining tables (and one cabinet that is left out).
// Stage    A (q/a)      B (q/a)      C (q/a)       D (q/a)      ratios, smallest first          median
// design   60/60        -            90/90         -            only 2 jobs: no suggestion
// milling  240/300 1.25 200/220 1.1  300/330 1.1   180/270 1.5  1.1, 1.1, 1.25, 1.5             (1.1 + 1.25) / 2 = 1.175
// joinery  600/780 1.3  500/700 1.4  720/900 1.25  400/520 1.3  1.25, 1.3, 1.3, 1.4             (1.3 + 1.3) / 2 = 1.3
// finish   180/200 1.111 150/600 4   240/1000 4.167 200/900 4.5 1.111, 4, 4.167, 4.5            (4 + 4.1667) / 2 = 4.0833,
//                                                                                                 held to the 3 limit
// carving  -            120/150      -             -            only 1 job: no suggestion
const JOBS: ClosedJob[] = [
  {
    id: "A",
    kind: "dining table",
    quotedMinutesByStage: { design: 60, milling: 240, joinery: 600, finish: 180 },
    actualMinutesByStage: { design: 60, milling: 300, joinery: 780, finish: 200 },
  },
  {
    id: "B",
    kind: "dining table",
    quotedMinutesByStage: { milling: 200, joinery: 500, finish: 150, carving: 120 },
    actualMinutesByStage: { milling: 220, joinery: 700, finish: 600, carving: 150 },
  },
  {
    id: "cab1",
    kind: "cabinet",
    quotedMinutesByStage: { milling: 100, joinery: 100, finish: 100 },
    actualMinutesByStage: { milling: 900, joinery: 900, finish: 900 },
  },
  {
    id: "C",
    kind: "dining table",
    quotedMinutesByStage: { design: 90, milling: 300, joinery: 720, finish: 240 },
    actualMinutesByStage: { design: 90, milling: 330, joinery: 900, finish: 1000 },
  },
  {
    id: "D",
    kind: "dining table",
    quotedMinutesByStage: { milling: 180, joinery: 400, finish: 200 },
    actualMinutesByStage: { milling: 270, joinery: 520, finish: 900 },
  },
];

describe("(f) suggestions from four closed jobs", () => {
  const r = suggestMultipliers(JOBS, { kind: "dining table" });
  test("stages with enough jobs", () => {
    expect(r.suggestions).toEqual([
      {
        stage: "milling",
        multiplier: 1.175,
        medianRatio: 1.175,
        clamped: false,
        jobIds: ["A", "B", "C", "D"],
        ratios: [1.25, 1.1, 1.1, 1.5],
        skippedJobIds: [],

        inUse: 1,
        worthOffering: true,
      },
      {
        stage: "joinery",
        multiplier: 1.3,
        medianRatio: 1.3,
        clamped: false,
        jobIds: ["A", "B", "C", "D"],
        ratios: [1.3, 1.4, 1.25, 1.3],
        skippedJobIds: [],

        inUse: 1,
        worthOffering: true,
      },
      {
        stage: "finish",
        multiplier: 3,
        medianRatio: 4.083,
        clamped: true,
        jobIds: ["A", "B", "C", "D"],
        ratios: [1.111, 4, 4.167, 4.5],
        skippedJobIds: [],

        inUse: 1,
        worthOffering: true,
      },
    ]);
  });
  test("stages with too few jobs get no suggestion", () => {
    expect(r.tooFewJobs).toEqual([
      { stage: "design", jobIds: ["A", "C"], jobCount: 2, skippedJobIds: [] },
      { stage: "carving", jobIds: ["B"], jobCount: 1, skippedJobIds: [] },
    ]);
  });
  test("the working names the jobs and the limit", () => {
    const finish = r.working.find((s) => s.label === "finish multiplier");
    expect(finish?.formula).toBe(
      "actual / quoted minutes on 4 jobs (A, B, C, D), smallest to largest: 1.111, 4, 4.167, 4.5; halfway between the two middle ones is 4.083, held to the highest allowed, 3",
    );
    expect(finish?.value).toBe("x 3");
    expect(r.working.find((s) => s.label === "design multiplier")?.value).toBe("no suggestion yet");
    for (const s of r.working) expect(`${s.label}${s.formula}${s.value}`).not.toMatch(NO_DASHES);
  });
  test("a lower minJobs and other limits", () => {
    const loose = suggestMultipliers(JOBS, { kind: "dining table", minJobs: 2, maxMultiplier: 5 });
    // design: 60/60 = 1 and 90/90 = 1, median 1. finish no longer clamped: 4.083.
    expect(loose.suggestions.find((s) => s.stage === "design")?.multiplier).toBe(1);
    expect(loose.suggestions.find((s) => s.stage === "finish")).toMatchObject({
      multiplier: 4.083,
      clamped: false,
    });
    // Without the kind filter the cabinet joins: milling ratios 1.1, 1.1, 1.25, 1.5, 9 -> middle one 1.25.
    const all = suggestMultipliers(JOBS);
    expect(all.suggestions.find((s) => s.stage === "milling")?.multiplier).toBe(1.25);
  });
  // Applying them to the table's labour:
  //   milling 300 x 1.175 = 352.5 -> 353 (half up); joinery 720 x 1.3 = 936; finish 245 x 3 = 735.
  //   design and sanding have no multiplier and keep their minutes.
  test("applyMultipliers scales minutes and leaves the price to the caller", () => {
    const lines = applyMultipliers(TABLE_QUOTE.labour, r.suggestions);
    expect(lines.map((l) => [l.stage, l.minutes])).toEqual([
      ["design", 90],
      ["milling", 353],
      ["joinery", 936],
      ["sanding", 333],
      ["finish", 735],
    ]);
    expect(TABLE_QUOTE.labour[1]?.minutes).toBe(300); // the input is not changed
    // Recomputing is the caller's step: 90 + 353 + 936 + 333 + 735 = 2,447 minutes.
    expect(computeQuote({ ...TABLE_QUOTE, labour: lines }).labourMinutes).toBe(2447);
  });
});
