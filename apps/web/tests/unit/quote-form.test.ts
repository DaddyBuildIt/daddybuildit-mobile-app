import { describe, expect, it } from "vitest";
import {
  appliedOnQuote,
  applyLessons,
  describeChange,
  firstProblem,
  lessonsFor,
  readDecimal,
  readDraft,
  readExtra,
  readMaterial,
  readMoneyText,
  readTime,
  splitMinutes,
  type DraftForm,
} from "@/lib/quote-form";
import { formatMinutes } from "@/lib/quotes";

describe("time", () => {
  it("shows hours and minutes, never decimal hours", () => {
    expect(formatMinutes(150)).toBe("2 h 30 min");
    expect(formatMinutes(60)).toBe("1 h");
    expect(formatMinutes(45)).toBe("45 min");
    expect(formatMinutes(0)).toBe("0 min");
    expect(formatMinutes(1688)).toBe("28 h 8 min");
  });

  it("reads hours and minutes as whole minutes", () => {
    expect(readTime("2", "30")).toEqual({ total: 150 });
    expect(readTime("", "")).toEqual({ total: 0 });
    expect(readTime("0", "45")).toEqual({ total: 45 });
    expect(splitMinutes(150)).toEqual({ hours: 2, minutes: 30 });
  });

  it("says what is wrong in each box", () => {
    expect(readTime("2.5", "0").hoursError).toBe("Use whole hours, like 2.");
    expect(readTime("1", "75").minutesError).toContain("0 to 59");
    expect(readTime("1", "x").minutesError).toBe("Use whole minutes, like 30.");
    expect(readTime("-1", "0").hoursError).toBeTruthy();
  });
});

describe("typed numbers", () => {
  it("reads plain decimals exactly and refuses the rest", () => {
    expect(readDecimal("37.5", { places: 2, max: 100, unit: "percent" })).toEqual({ value: 37.5 });
    expect(
      readDecimal("30%", { places: 2, max: 100, unit: "percent", allowPercentSign: true }),
    ).toEqual({
      value: 30,
    });
    expect(readDecimal("", { places: 2, max: 100, unit: "percent" }).error).toBe("This is needed.");
    expect(readDecimal("1e3", { places: 2, max: 100, unit: "percent" }).error).toContain(
      "numbers only",
    );
    expect(readDecimal("1.234", { places: 2, max: 100, unit: "percent" }).error).toBe(
      "Use at most 2 decimal places.",
    );
    expect(readDecimal("101", { places: 2, max: 100, unit: "percent" }).error).toBe(
      "This can be at most 100 percent.",
    );
  });

  it("reads money through the engine", () => {
    expect(readMoneyText("$1,234.50")).toEqual({ cents: 123450 });
    expect(readMoneyText("12")).toEqual({ cents: 1200 });
    expect(readMoneyText("").error).toContain("Type an amount");
    expect(readMoneyText("-5").error).toBe("This cannot be below zero.");
    expect(readMoneyText("1.005").error).toContain("2 decimal places");
    expect(readMoneyText("lots").error).toContain("numbers only");
  });

  it("turns the material sheet's text into a line, or names each box", () => {
    const ok = readMaterial(
      { name: " Walnut ", quantity: "10", unit: "board_foot", cost: "12.00", waste: "10" },
      "m1",
    );
    expect(ok.row).toEqual({
      id: "m1",
      name: "Walnut",
      quantity: 10,
      unit: "board_foot",
      unitCostCents: 1200,
      wastePercent: 10,
    });
    const blank = readMaterial({ name: "", quantity: "", unit: "each", cost: "", waste: "" }, "m2");
    expect(blank.row).toBeUndefined();
    expect(Object.keys(blank.problems).sort()).toEqual(["cost", "name", "quantity"]);
    expect(
      readMaterial({ name: "x", quantity: "1", unit: "each", cost: "1", waste: "" }, "m3").row
        ?.wastePercent,
    ).toBe(0);
    expect(readExtra({ name: "Delivery", amount: "50" }, "e1").row).toEqual({
      id: "e1",
      name: "Delivery",
      amountCents: 5000,
    });
    expect(readExtra({ name: "", amount: "x" }, "e2").problems).toEqual({
      name: "Give this extra a name, like Delivery.",
      amount: "Use numbers only, like 12 or $12.50.",
    });
  });
});

const worked = (patch: Partial<DraftForm> = {}): DraftForm => ({
  title: "Walnut table",
  customerId: "",
  jobTypeId: "",
  materials: [
    {
      id: "m1",
      name: "Walnut",
      quantity: 10,
      unit: "board_foot",
      unitCostCents: 1200,
      wastePercent: 10,
    },
  ],
  labour: [
    { id: "l1", stage: "Design", minutes: 60 },
    { id: "l2", stage: "Milling", minutes: 150 },
  ],
  extras: [{ id: "e1", name: "Delivery", amountCents: 5000 }],
  margin: "30",
  deposit: "50",
  finalRounding: "none",
  lines: [{ key: "k1", description: "A walnut table", quantity: "1", unit: "table" }],
  lessonsApplied: {},
  rawMinutes: {},
  ...patch,
});

describe("the live price", () => {
  it("is the worked example: cost $430.64, price $615.20, deposit $307.60", () => {
    const r = readDraft(worked(), 7104);
    expect(r.result?.costCents).toBe(43064);
    expect(r.result?.priceCents).toBe(61520);
    expect(r.result?.depositCents).toBe(30760);
    expect(r.priceReady).toBe(true);
    expect(r.payload?.customerLines).toEqual([
      { description: "A walnut table", quantity: 1, unit: "table" },
    ]);
    expect(r.payload?.customerId).toBeNull();
  });

  it("rounds up to the next $5", () => {
    expect(readDraft(worked({ finalRounding: "five_dollars" }), 7104).result?.priceCents).toBe(
      62000,
    );
  });

  it("follows the shop rate it is given", () => {
    expect(readDraft(worked(), 9188).result?.priceCents).toBeGreaterThan(61520);
  });

  it("cannot be saved with a blank title, a bad margin or a half-written line, and says why", () => {
    const noTitle = readDraft(worked({ title: " " }), 7104);
    expect(noTitle.payload).toBeUndefined();
    expect(firstProblem(noTitle)).toBe("Give this quote a title.");
    const badMargin = readDraft(worked({ margin: "100" }), 7104);
    expect(badMargin.payload).toBeUndefined();
    expect(badMargin.priceReady).toBe(false);
    expect(badMargin.result?.costCents).toBe(43064); // the lines still add up
    expect(firstProblem(badMargin)).toBe("Margin: The margin must be under 100%.");
    const badLine = readDraft(
      worked({ lines: [{ key: "k", description: "", quantity: "2", unit: "" }] }),
      7104,
    );
    expect(badLine.lineProblems.k).toContain("Describe");
    expect(badLine.payload).toBeUndefined();
  });

  it("ignores a fully empty line, and keeps the others in order", () => {
    const r = readDraft(
      worked({
        lines: [
          { key: "a", description: "One", quantity: "", unit: "" },
          { key: "b", description: "", quantity: "", unit: "" },
          { key: "c", description: "Two", quantity: "", unit: " sets " },
        ],
      }),
      7104,
    );
    expect(r.payload?.customerLines).toEqual([
      { description: "One", quantity: null, unit: null },
      { description: "Two", quantity: null, unit: "sets" },
    ]);
  });

  it("puts an engine refusal in plain words", () => {
    const r = readDraft(
      worked({
        materials: [
          { id: "m1", name: "A", quantity: 1, unit: "each", unitCostCents: 1, wastePercent: 0 },
          { id: "m1", name: "B", quantity: 1, unit: "each", unitCostCents: 1, wastePercent: 0 },
        ],
      }),
      7104,
    );
    expect(r.payload).toBeUndefined();
    expect(r.problems.general).toBeTruthy();
  });
});

describe("use what your past jobs taught you", () => {
  const labour = [
    { id: "l1", stage: "Design", minutes: 60 },
    { id: "l2", stage: "Milling", minutes: 300 },
    { id: "l3", stage: "Finish", minutes: 100 },
  ];

  it("applies the multipliers through the engine and says what changed", () => {
    const { labour: next, changes } = applyLessons(labour, { Milling: 1.175, Design: 1 });
    expect(next.map((l) => l.minutes)).toEqual([60, 353, 100]); // 352.5 rounds up
    expect(changes).toEqual([{ stage: "Milling", fromMinutes: 300, toMinutes: 353 }]);
    expect(describeChange(changes[0]!)).toBe("Milling: 5 h became 5 h 53 min.");
    expect(labour[1]!.minutes).toBe(300); // the originals are untouched
  });

  it("ignores stages the quote does not have", () => {
    expect(lessonsFor(labour, { Carving: 2, Milling: 1.2 })).toEqual({ Milling: 1.2 });
    const none = applyLessons(labour, { Carving: 2 });
    expect(none.changes).toEqual([]);
    expect(none.labour).toEqual(labour);
  });

  it("does nothing with no multipliers, and survives a bad one", () => {
    expect(applyLessons(labour, {}).changes).toEqual([]);
    expect(applyLessons(labour, { Milling: 5000 }).changes).toEqual([]);
  });

  it("marks the lines it adjusted, and never adjusts a marked line again", () => {
    const first = applyLessons(labour, { Milling: 1.2, Finish: 2 });
    expect(first.labour.map((l) => l.minutes)).toEqual([60, 360, 200]);
    expect(first.applied).toEqual({ l2: 1.2, l3: 2 });

    // The same lessons again: nothing is offered and nothing moves.
    expect(lessonsFor(first.labour, { Milling: 1.2, Finish: 2 }, first.applied)).toEqual({});
    const again = applyLessons(first.labour, { Milling: 1.2, Finish: 2 }, first.applied);
    expect(again.labour).toEqual(first.labour);
    expect(again.changes).toEqual([]);
    expect(again.applied).toEqual(first.applied);
  });

  it("applies a new multiplier only to lines not yet adjusted", () => {
    const first = applyLessons(labour, { Milling: 1.2 });
    // A new lesson for Finish arrives later; Milling's stays used up even at another number.
    const second = applyLessons(first.labour, { Milling: 1.5, Finish: 2 }, first.applied);
    expect(second.labour.map((l) => l.minutes)).toEqual([60, 360, 200]);
    expect(second.applied).toEqual({ l2: 1.2, l3: 2 });
  });

  it("offers the lesson for a new line added to a stage that was already adjusted", () => {
    const first = applyLessons(labour, { Milling: 2 });
    const more = [...first.labour, { id: "l4", stage: "Milling", minutes: 30 }];
    expect(lessonsFor(more, { Milling: 2 }, first.applied)).toEqual({ Milling: 2 });
    const next = applyLessons(more, { Milling: 2 }, first.applied);
    expect(next.labour.map((l) => l.minutes)).toEqual([60, 600, 100, 60]);
  });

  it("does not mark a line with no minutes, so it can still learn once it has some", () => {
    const empty = [{ id: "l1", stage: "Milling", minutes: 0 }];
    const first = applyLessons(empty, { Milling: 2 });
    expect(first.applied).toEqual({});
    expect(lessonsFor(empty, { Milling: 2 }, first.applied)).toEqual({ Milling: 2 });
  });

  it("offers nothing for a multiplier of 1", () => {
    expect(lessonsFor(labour, { Milling: 1 })).toEqual({});
  });

  it("keeps the marks only for lines still on the quote, and sends them with the draft", () => {
    const form = worked({ lessonsApplied: { l2: 1.2, gone: 3 } });
    expect(appliedOnQuote(form)).toEqual({ l2: 1.2 });
    expect(readDraft(form, 7104).payload?.lessonsApplied).toEqual({ l2: 1.2 });
  });

  it("keeps what the maker typed before the lesson, exactly, for each line it adjusted", () => {
    // 97 minutes x 1.65 = 160.05, which rounds to 160: the 97 is kept, never 160 / 1.65.
    const typed = [{ id: "l9", stage: "Finish", minutes: 97 }, ...labour];
    const first = applyLessons(typed, { Finish: 1.65, Milling: 1.2 });
    expect(first.labour.map((l) => l.minutes)).toEqual([160, 60, 360, 165]);
    expect(first.raw).toEqual({ l9: 97, l2: 300, l3: 100 });
    // Pressing again changes nothing, the typed minutes included.
    const again = applyLessons(first.labour, { Finish: 1.65 }, first.applied, first.raw);
    expect(again.raw).toEqual(first.raw);
    // A line added later keeps its own typed minutes beside the earlier ones.
    const more = [...first.labour, { id: "l4", stage: "Milling", minutes: 30 }];
    const next = applyLessons(more, { Milling: 1.2 }, first.applied, first.raw);
    expect(next.raw).toEqual({ ...first.raw, l4: 30 });
  });

  it("sends the typed minutes with the draft only for lines that still carry their lesson", () => {
    const form = worked({
      lessonsApplied: { l2: 1.2, gone: 3 },
      rawMinutes: { l2: 125, gone: 10, l1: 60 },
    });
    expect(readDraft(form, 7104).payload?.rawMinutes).toEqual({ l2: 125 });
  });
});
