import { describe, expect, test } from "vitest";
import {
  applyMultipliers,
  boardFeet,
  canonicalizeQuote,
  computeCloseout,
  computeJobCheck,
  computeQuote,
  computeShopRate,
  convertTime,
  ENGINE_VERSION,
  EngineError,
  formatCents,
  isEngineError,
  linearFeet,
  markupFromMargin,
  marginFromMarkup,
  parseMoneyToCents,
  priceFromCostAndMargin,
  squareFeet,
  suggestMultipliers,
  unitLabel,
  UNITS,
  type EngineErrorCode,
  type QuoteInput,
} from "../src/index";

function expectCode(fn: () => unknown, code: EngineErrorCode, field?: string): void {
  let thrown: unknown;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }
  expect(thrown, `expected ${code}`).toBeInstanceOf(EngineError);
  expect(isEngineError(thrown)).toBe(true);
  expect((thrown as EngineError).code).toBe(code);
  if (field !== undefined) expect((thrown as EngineError).field).toBe(field);
  expect((thrown as EngineError).message).not.toMatch(/[\u2013\u2014]/);
}

const QUOTE: QuoteInput = {
  shopRateCents: 7104,
  materials: [
    {
      id: "m1",
      name: "Walnut",
      quantity: 10,
      unit: "board_foot",
      unitCostCents: 1400,
      wastePercent: 15,
    },
  ],
  labour: [{ id: "l1", stage: "joinery", minutes: 120 }],
  extras: [{ id: "e1", name: "Delivery", amountCents: 5000 }],
  marginPercent: 30,
  finalRounding: "dollar",
};

const SHOP = {
  overheadLines: [{ id: "rent", name: "Rent", monthlyCents: 110000 }],
  payWantedYearCents: 5_500_000,
  weeksPerYear: 48,
  hoursPerWeek: 40,
  billablePercent: 50,
};

const JOB = {
  priceCents: 185000,
  materialsCents: 42000,
  otherCostsCents: 9000,
  cardFeePercent: 3,
  hours: 28,
};

const CLOSE = {
  priceCents: 100000,
  quotedMinutesByStage: { joinery: 60 },
  quotedMaterialsCents: 0,
  quotedExtrasCents: 0,
  actualMinutesByStage: { joinery: 90 },
  actualMaterialsCents: 0,
  actualExtrasCents: 0,
};

describe("invalid quotes throw EngineError with the right code", () => {
  const mat = (change: object) => ({
    ...QUOTE,
    materials: [{ ...QUOTE.materials[0]!, ...change }],
  });
  test.each([
    [
      "negative money",
      mat({ unitCostCents: -100 }),
      "NEGATIVE_MONEY",
      "materials[0].unitCostCents",
    ],
    [
      "non-integer cents",
      mat({ unitCostCents: 14.5 }),
      "NON_INTEGER_CENTS",
      "materials[0].unitCostCents",
    ],
    ["NaN", mat({ quantity: NaN }), "NOT_A_NUMBER", "materials[0].quantity"],
    ["Infinity", { ...QUOTE, shopRateCents: Infinity }, "NOT_A_NUMBER", "shopRateCents"],
    ["a number as text", mat({ quantity: "10" }), "NOT_A_NUMBER", "materials[0].quantity"],
    [
      "quantity with 4 places",
      mat({ quantity: 1.2345 }),
      "TOO_MANY_DECIMALS",
      "materials[0].quantity",
    ],
    ["tiny quantity", mat({ quantity: 1e-7 }), "TOO_MANY_DECIMALS", "materials[0].quantity"],
    [
      "waste with 3 places",
      mat({ wastePercent: 12.345 }),
      "TOO_MANY_DECIMALS",
      "materials[0].wastePercent",
    ],
    ["negative quantity", mat({ quantity: -1 }), "NEGATIVE_NUMBER", "materials[0].quantity"],
    ["huge quantity", mat({ quantity: 1e30 }), "OUT_OF_RANGE", "materials[0].quantity"],
    ["waste over 1000%", mat({ wastePercent: 1001 }), "OUT_OF_RANGE", "materials[0].wastePercent"],
    ["unknown unit", mat({ unit: "gallon" }), "INVALID_UNIT", "materials[0].unit"],
    [
      "money over the limit",
      { ...QUOTE, shopRateCents: 100_000_000_001 },
      "MONEY_TOO_LARGE",
      "shopRateCents",
    ],
    ["margin of 100", { ...QUOTE, marginPercent: 100 }, "MARGIN_OUT_OF_RANGE", "marginPercent"],
    ["margin below 0", { ...QUOTE, marginPercent: -5 }, "MARGIN_OUT_OF_RANGE", "marginPercent"],
    [
      "margin with 3 places",
      { ...QUOTE, marginPercent: 30.125 },
      "TOO_MANY_DECIMALS",
      "marginPercent",
    ],
    ["margin missing", { ...QUOTE, marginPercent: undefined }, "MISSING_FIELD", "marginPercent"],
    [
      "bad rounding",
      { ...QUOTE, finalRounding: "ten_dollars" },
      "INVALID_ROUNDING",
      "finalRounding",
    ],
    ["deposit over 100", { ...QUOTE, depositPercent: 101 }, "OUT_OF_RANGE", "depositPercent"],
    [
      "blank stage",
      { ...QUOTE, labour: [{ id: "l1", stage: "  ", minutes: 5 }] },
      "INVALID_STAGE",
      "labour[0].stage",
    ],
    [
      "blank id",
      { ...QUOTE, extras: [{ id: "", name: "x", amountCents: 1 }] },
      "INVALID_ID",
      "extras[0].id",
    ],
    [
      "duplicate ids",
      { ...QUOTE, labour: [QUOTE.labour[0]!, { ...QUOTE.labour[0]!, stage: "finish" }] },
      "DUPLICATE_ID",
      "labour[1].id",
    ],
    ["materials not a list", { ...QUOTE, materials: {} }, "INVALID_INPUT", "materials"],
    ["extras missing", { ...QUOTE, extras: undefined }, "MISSING_FIELD", "extras"],
    [
      "negative extra",
      { ...QUOTE, extras: [{ id: "e", name: "x", amountCents: -1 }] },
      "NEGATIVE_MONEY",
      "extras[0].amountCents",
    ],
  ] as [string, unknown, EngineErrorCode, string][])("%s", (_name, input, code, field) => {
    expectCode(() => computeQuote(input as QuoteInput), code, field);
    expectCode(() => canonicalizeQuote(input as QuoteInput), code, field);
  });
  test("not an object at all", () => {
    expectCode(() => computeQuote(null as unknown as QuoteInput), "MISSING_FIELD");
    expectCode(() => computeQuote("quote" as unknown as QuoteInput), "INVALID_INPUT");
  });
  test("a result too large to hold exactly", () => {
    expectCode(
      () =>
        computeQuote(
          mat({
            quantity: 1_000_000,
            unitCostCents: 100_000_000_000,
            wastePercent: 0,
          }) as QuoteInput,
        ),
      "RESULT_TOO_LARGE",
    );
  });
});

describe("invalid shop rates", () => {
  test.each([
    ["zero billable hours", { billablePercent: 0 }, "ZERO_BILLABLE_HOURS"],
    ["zero weeks", { weeksPerYear: 0 }, "ZERO_BILLABLE_HOURS"],
    ["53 weeks", { weeksPerYear: 53 }, "OUT_OF_RANGE"],
    ["169 hours a week", { hoursPerWeek: 169 }, "OUT_OF_RANGE"],
    ["billable over 100", { billablePercent: 100.01 }, "OUT_OF_RANGE"],
    ["billable with 3 places", { billablePercent: 50.125 }, "TOO_MANY_DECIMALS"],
    ["negative pay", { payWantedYearCents: -1 }, "NEGATIVE_MONEY"],
    ["pay in dollars and cents", { payWantedYearCents: 55000.5 }, "NON_INTEGER_CENTS"],
    ["pay missing", { payWantedYearCents: undefined }, "MISSING_FIELD"],
    ["negative helper wages", { helperWagesYearCents: -5 }, "NEGATIVE_MONEY"],
    ["NaN hours", { hoursPerWeek: NaN }, "NOT_A_NUMBER"],
    [
      "duplicate overhead ids",
      {
        overheadLines: [
          { id: "a", name: "x", monthlyCents: 1 },
          { id: "a", name: "y", monthlyCents: 2 },
        ],
      },
      "DUPLICATE_ID",
    ],
    [
      "overhead line negative",
      { overheadLines: [{ id: "a", name: "x", monthlyCents: -1 }] },
      "NEGATIVE_MONEY",
    ],
  ] as [string, object, EngineErrorCode][])("%s", (_name, change, code) => {
    expectCode(() => computeShopRate({ ...SHOP, ...change } as typeof SHOP), code);
  });
});

describe("invalid job checks, close-outs, suggestions and helpers", () => {
  test("job check", () => {
    expectCode(() => computeJobCheck({ ...JOB, hours: 0 }), "ZERO_HOURS", "hours");
    expectCode(
      () => computeJobCheck({ ...JOB, cardFeePercent: 101 }),
      "OUT_OF_RANGE",
      "cardFeePercent",
    );
    expectCode(
      () => computeJobCheck({ ...JOB, cardFeePercent: 2.999 }),
      "TOO_MANY_DECIMALS",
      "cardFeePercent",
    );
    expectCode(() => computeJobCheck({ ...JOB, hours: 1.0001 }), "TOO_MANY_DECIMALS", "hours");
    expectCode(
      () => computeJobCheck({ ...JOB, materialsCents: -1 }),
      "NEGATIVE_MONEY",
      "materialsCents",
    );
    expectCode(
      () =>
        computeJobCheck({ ...JOB, shopRate: { overheadPerHourCents: 1.5, payPerHourCents: 1 } }),
      "NON_INTEGER_CENTS",
      "shopRate.overheadPerHourCents",
    );
  });
  test("close-out", () => {
    expectCode(
      () => computeCloseout({ ...CLOSE, actualMinutesByStage: { joinery: -1 } }),
      "NEGATIVE_NUMBER",
    );
    expectCode(
      () => computeCloseout({ ...CLOSE, actualMinutesByStage: { "": 5 } }),
      "INVALID_STAGE",
    );
    expectCode(
      () =>
        computeCloseout({
          ...CLOSE,
          quotedMinutesByStage: [] as unknown as Record<string, number>,
        }),
      "INVALID_INPUT",
    );
    expectCode(
      () => computeCloseout({ ...CLOSE, priceCents: 10.5 }),
      "NON_INTEGER_CENTS",
      "priceCents",
    );
  });
  test("close-out with no time gives no profit per hour rather than dividing by zero", () => {
    const r = computeCloseout({ ...CLOSE, quotedMinutesByStage: {}, actualMinutesByStage: {} });
    expect(r.profitPerHourCents).toBeNull();
    expect(r.quotedProfitPerHourCents).toBeNull();
    expect(r.stages).toEqual([]);
  });
  test("suggestions", () => {
    const job = { id: "a", quotedMinutesByStage: { x: 1 }, actualMinutesByStage: { x: 1 } };
    expectCode(() => suggestMultipliers([job, job]), "DUPLICATE_ID");
    expectCode(() => suggestMultipliers([job], { minJobs: 0 }), "INVALID_OPTION");
    expectCode(() => suggestMultipliers([job], { minJobs: 2.5 }), "INVALID_INPUT");
    expectCode(
      () => suggestMultipliers([job], { minMultiplier: 2, maxMultiplier: 1 }),
      "INVALID_OPTION",
    );
    expectCode(() => suggestMultipliers([job], { maxMultiplier: 1.0001 }), "TOO_MANY_DECIMALS");
    expectCode(() => suggestMultipliers([{ ...job, id: " " }]), "INVALID_ID");
    expectCode(() => suggestMultipliers("jobs" as never), "INVALID_INPUT");
    expect(suggestMultipliers([]).suggestions).toEqual([]);
  });
  test("applyMultipliers", () => {
    const lines = [{ id: "l", stage: "x", minutes: 10 }];
    expectCode(() => applyMultipliers(lines, { x: -1 }), "NEGATIVE_NUMBER");
    expectCode(() => applyMultipliers(lines, { x: 1.2345 }), "TOO_MANY_DECIMALS");
    expectCode(
      () =>
        applyMultipliers(lines, [
          { stage: "x", multiplier: 1 },
          { stage: "x", multiplier: 2 },
        ]),
      "DUPLICATE_ID",
    );
    expectCode(() => applyMultipliers([{ id: "l", stage: "", minutes: 1 }], {}), "INVALID_STAGE");
  });
  test("margin helpers", () => {
    expectCode(() => markupFromMargin(100), "MARGIN_OUT_OF_RANGE");
    expectCode(() => priceFromCostAndMargin(100, 150), "MARGIN_OUT_OF_RANGE");
    expectCode(() => priceFromCostAndMargin(100, 99.999), "TOO_MANY_DECIMALS");
    expectCode(() => marginFromMarkup(-1), "NEGATIVE_NUMBER");
    expectCode(() => marginFromMarkup(NaN), "NOT_A_NUMBER");
  });
  test("money text", () => {
    expectCode(() => parseMoneyToCents("   "), "EMPTY_TEXT");
    for (const junk of [
      "abc",
      "1,23",
      "12,3456",
      "5.",
      "$ 5",
      "1e3",
      "$-5",
      "--5",
      "5$",
      "1.2.3",
      "0x10",
      "१२",
    ]) {
      expectCode(() => parseMoneyToCents(junk), "INVALID_MONEY_TEXT");
    }
    expectCode(() => parseMoneyToCents("-$5.00"), "NEGATIVE_MONEY");
    expectCode(() => parseMoneyToCents("0.001"), "TOO_MANY_DECIMALS");
    expectCode(() => parseMoneyToCents("1000000000.01"), "MONEY_TOO_LARGE");
    expectCode(() => parseMoneyToCents(5 as unknown as string), "INVALID_TEXT");
    expectCode(() => formatCents(1.5), "NON_INTEGER_CENTS");
    expectCode(() => formatCents(2 ** 60), "RESULT_TOO_LARGE");
  });
});

describe("edges that are easy to get wrong", () => {
  test("money text that is accepted", () => {
    expect(parseMoneyToCents("1234.5")).toBe(123450);
    expect(parseMoneyToCents("$1,234.50")).toBe(123450);
    expect(parseMoneyToCents(" 12 ")).toBe(1200);
    expect(parseMoneyToCents(".5")).toBe(50);
    expect(parseMoneyToCents("$0.07")).toBe(7);
    expect(parseMoneyToCents("1000000000")).toBe(100_000_000_000);
    expect(parseMoneyToCents("0")).toBe(0);
  });
  test("formatCents", () => {
    expect(formatCents(-500)).toBe("-$5.00");
    expect(formatCents(-123456789)).toBe("-$1,234,567.89");
    expect(formatCents(99)).toBe("$0.99");
    expect(formatCents(100000)).toBe("$1,000.00");
  });
  // Cost $10.67 at 33.33% margin: exact price = 1,067 x 10,000 / 6,667 = 1,600.4199... cents,
  // which rounds to $16.00 at the cent. Rounding that up "to the next dollar" from $16.00 would
  // leave it at $16.00 and a margin of $5.33 / $16.00 = 33.31%, under the 33.33% asked. The engine
  // rounds up from the exact price instead, giving $17.00 (margin $6.33 / $17.00 = 37.24%), and the
  // working says why.
  test("final rounding goes up from the exact price, so the margin is never short", () => {
    const r = computeQuote({
      shopRateCents: 0,
      materials: [],
      labour: [],
      extras: [{ id: "e", name: "Kit", amountCents: 1067 }],
      marginPercent: 33.33,
      finalRounding: "dollar",
    });
    expect(r.priceBeforeRoundingCents).toBe(1600);
    expect(r.priceCents).toBe(1700);
    expect(r.trueMarginPercent).toBe(37.24);
    expect(r.working.find((s) => s.label === "Rounded up to the next $1")?.formula).toBe(
      "the exact price is a fraction of a cent above $16.00, so it goes up to the next $1 to keep the full margin",
    );
    // With no final rounding the price stays $16.00: the cent rounding can leave the margin a hair short.
    const none = computeQuote({
      shopRateCents: 0,
      materials: [],
      labour: [],
      extras: [{ id: "e", name: "Kit", amountCents: 1067 }],
      marginPercent: 33.33,
      finalRounding: "none",
    });
    expect(none.priceCents).toBe(1600);
    expect(none.trueMarginPercent).toBe(33.31);
  });
  test("a price already on a step is not moved", () => {
    // $70.00 at 30% margin: 7,000 / 0.7 = $100.00 exactly. Stays $100.00 for both roundings.
    const base = {
      shopRateCents: 0,
      materials: [],
      labour: [],
      marginPercent: 30,
      extras: [{ id: "e", name: "x", amountCents: 7000 }],
    };
    expect(computeQuote({ ...base, finalRounding: "dollar" }).priceCents).toBe(10000);
    expect(computeQuote({ ...base, finalRounding: "five_dollars" }).priceCents).toBe(10000);
  });
  test("an empty quote is $0.00 with no margin or markup", () => {
    const r = computeQuote({
      shopRateCents: 7104,
      materials: [],
      labour: [],
      extras: [],
      marginPercent: 30,
      finalRounding: "five_dollars",
    });
    expect([r.costCents, r.priceCents, r.trueMarginPercent, r.trueMarkupPercent]).toEqual([
      0,
      0,
      null,
      null,
    ]);
  });
  test("half-cent line totals go up", () => {
    // 0.5 board feet x $0.01 = 0.5 cent -> 1 cent. 1 minute at $0.30 an hour = 0.5 cent -> 1 cent.
    const r = computeQuote({
      shopRateCents: 30,
      materials: [{ id: "m", name: "x", quantity: 0.5, unit: "board_foot", unitCostCents: 1 }],
      labour: [{ id: "l", stage: "sanding", minutes: 1 }],
      extras: [],
      marginPercent: 0,
      finalRounding: "none",
    });
    expect(r.materials[0]?.totalCents).toBe(1);
    expect(r.labour[0]?.totalCents).toBe(1);
  });
  test("negative results round half away from zero", () => {
    // Left over -$0.05 over 10 hours = -0.5 cent an hour -> -1 cent.
    const r = computeJobCheck({
      priceCents: 0,
      materialsCents: 5,
      otherCostsCents: 0,
      cardFeePercent: 0,
      hours: 10,
    });
    expect(r.leftOverPerHourCents).toBe(-1);
  });
  test("canonical string", () => {
    const s = canonicalizeQuote(QUOTE);
    expect(s).toBe(
      '{"depositPercent":null,"engineVersion":"1.0.0","extras":[{"amountCents":5000,"id":"e1","name":"Delivery"}],' +
        '"finalRounding":"dollar","labour":[{"id":"l1","minutes":120,"stage":"joinery"}],"marginPercent":30,' +
        '"materials":[{"id":"m1","name":"Walnut","quantity":10,"unit":"board_foot","unitCostCents":1400,"wastePercent":15}],' +
        '"shopRateCents":7104}',
    );
    expect(s).toContain(`"engineVersion":"${ENGINE_VERSION}"`);
    // 1.50 and 1.5 are the same number; a left-out waste is 0; unknown fields are dropped.
    const a = canonicalizeQuote({
      ...QUOTE,
      materials: [{ ...QUOTE.materials[0]!, quantity: 1.5, wastePercent: 0 }],
    });
    const b = canonicalizeQuote({
      ...QUOTE,
      materials: [
        { id: "m1", name: "Walnut", quantity: 1.5, unit: "board_foot", unitCostCents: 1400 },
      ],
      note: "ignored",
    } as QuoteInput);
    expect(a).toBe(b);
    expect(canonicalizeQuote({ ...QUOTE, depositPercent: undefined })).toBe(s);
    expect(canonicalizeQuote({ ...QUOTE, marginPercent: 30.5 })).toContain('"marginPercent":30.5');
    // Names are text and are escaped, never trusted.
    expect(
      canonicalizeQuote({ ...QUOTE, extras: [{ id: "e1", name: 'Say "hi"\n', amountCents: 1 }] }),
    ).toContain('"name":"Say \\"hi\\"\\n"');
  });
});

describe("units", () => {
  test("the table", () => {
    expect(UNITS.map((u) => u.key)).toEqual([
      "each",
      "board_foot",
      "square_foot",
      "linear_foot",
      "hour",
      "minute",
    ]);
    expect(unitLabel("board_foot", 1)).toBe("board foot");
    expect(unitLabel("board_foot", 2.5)).toBe("board feet");
    expect(unitLabel("each", 3)).toBe("each");
  });
  test("board feet", () => {
    // 2 x 8 x 96 = 1,536 cubic inches x 3 pieces = 4,608 / 144 = 32 board feet.
    expect(boardFeet(2, 8, 96, 3)).toBe(32);
    // 1 x 6 x 96 = 576 / 144 = 4.
    expect(boardFeet(1, 6, 96)).toBe(4);
    // 0.75 x 5.5 x 30 = 123.75 / 144 = 0.859375 -> 0.859.
    expect(boardFeet(0.75, 5.5, 30)).toBe(0.859);
    // 1 x 1 x 1 = 1 / 144 = 0.006944 -> 0.007.
    expect(boardFeet(1, 1, 1)).toBe(0.007);
    expectCode(() => boardFeet(1, 1, 1, 1.5), "INVALID_INPUT");
    expectCode(() => boardFeet(-1, 1, 1), "NEGATIVE_NUMBER");
  });
  test("square feet, linear feet and time", () => {
    // 24 x 48 = 1,152 / 144 = 8 square feet.
    expect(squareFeet(24, 48)).toBe(8);
    // 96 / 12 = 8; 100 / 12 = 8.333.
    expect(linearFeet(96)).toBe(8);
    expect(linearFeet(100)).toBe(8.333);
    expect(convertTime(1.5, "hour", "minute")).toBe(90);
    expect(convertTime(100, "minute", "hour")).toBe(1.667);
  });
});
