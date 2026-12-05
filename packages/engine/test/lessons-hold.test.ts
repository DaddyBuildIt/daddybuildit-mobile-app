// Suggestions that hold (engine 1.1.0). A suggestion is judged from actual minutes against
// the maker's own estimate before any lesson was applied, so a lesson in use is neither
// offered again nor offered for removal while jobs keep matching it. Each worked example
// has its arithmetic in a comment.
import { describe, expect, test } from "vitest";
import {
  applyMultipliers,
  changeInCents,
  ENGINE_VERSION,
  EngineError,
  rawEstimate,
  suggestMultipliers,
  type ClosedJob,
  type EngineErrorCode,
} from "../src/index";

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

describe("rawEstimate: the maker's own estimate", () => {
  test("with no lesson applied, the quoted minutes are the estimate", () => {
    const r = rawEstimate({
      labour: [
        { id: "l1", stage: "Design", minutes: 60 },
        { id: "l2", stage: "Finish", minutes: 100 },
        { id: "l3", stage: "Finish", minutes: 20 },
      ],
    });
    // Finish: 100 + 20 = 120.
    expect(r.minutesByStage).toEqual({ Design: 60, Finish: 120 });
    expect(r.lines.map((l) => l.source)).toEqual(["no_lesson", "no_lesson", "no_lesson"]);
  });

  test("the minutes the maker typed are used exactly, not divided back from a rounded number", () => {
    // Typed 97 minutes; x 1.65 = 160.05, rounded half up to 160 whole minutes.
    // Dividing back would give 160 / 1.65 = 96.97 (wrong); the typed 97 is kept.
    const [line] = applyMultipliers([{ id: "l2", stage: "Finish", minutes: 97 }], {
      Finish: 1.65,
    });
    expect(line!.minutes).toBe(160);
    const r = rawEstimate({
      labour: [{ id: "l2", stage: "Finish", minutes: 160 }],
      lessonsApplied: { l2: 1.65 },
      rawMinutes: { l2: 97 },
    });
    expect(r.minutesByStage).toEqual({ Finish: 97 });
    expect(r.lines[0]).toEqual({
      id: "l2",
      stage: "Finish",
      minutes: 160,
      rawMinutes: 97,
      multiplier: 1.65,
      source: "typed",
    });
    expect(r.working[0]).toEqual({
      label: "Finish estimate",
      formula: "you typed 97 minutes; x 1.65 from past jobs gave 160",
      value: "97 minutes",
    });
  });

  test("a quote stored before the typed minutes were kept is worked back, to 3 places", () => {
    // 160 / 1.65 = 96.9696... = 96.970 (half up at 3 places).
    const r = rawEstimate({
      labour: [{ id: "l2", stage: "Finish", minutes: 160 }],
      lessonsApplied: { l2: 1.65 },
    });
    expect(r.minutesByStage).toEqual({ Finish: 96.97 });
    expect(r.lines[0]!.source).toBe("worked_back");
    expect(r.working[0]!.formula).toBe("160 quoted minutes / 1.65 from past jobs");
  });

  test("a line changed by hand after the lesson is worked back from what is quoted now", () => {
    // Typed 100, x 1.6 = 160, then the maker changed it to 170: 170 / 1.6 = 106.25.
    const r = rawEstimate({
      labour: [{ id: "l2", stage: "Finish", minutes: 170 }],
      lessonsApplied: { l2: 1.6 },
      rawMinutes: { l2: 100 },
    });
    expect(r.minutesByStage).toEqual({ Finish: 106.25 });
    expect(r.lines[0]!.source).toBe("worked_back");
  });

  test("marks for lines no longer on the quote are ignored, and stages keep their order", () => {
    // Milling: 120 typed (x 1.5 = 180) + 30 with no lesson = 150. Design: 60.
    const r = rawEstimate({
      labour: [
        { id: "a", stage: "Milling", minutes: 180 },
        { id: "b", stage: "Design", minutes: 60 },
        { id: "c", stage: "Milling", minutes: 30 },
      ],
      lessonsApplied: { a: 1.5, gone: 2 },
      rawMinutes: { a: 120, gone: 10 },
    });
    expect(r.minutesByStage).toEqual({ Milling: 150, Design: 60 });
    expect(Object.keys(r.minutesByStage)).toEqual(["Milling", "Design"]);
  });

  test("refuses a multiplier of 0, a bad typed number and two lines with one id", () => {
    expectCode(
      () =>
        rawEstimate({
          labour: [{ id: "a", stage: "Milling", minutes: 10 }],
          lessonsApplied: { a: 0 },
        }),
      "INVALID_INPUT",
      "lessonsApplied.a",
    );
    expectCode(
      () =>
        rawEstimate({
          labour: [{ id: "a", stage: "Milling", minutes: 10 }],
          lessonsApplied: { a: 2 },
          rawMinutes: { a: -5 },
        }),
      "NEGATIVE_NUMBER",
      "rawMinutes.a",
    );
    expectCode(
      () =>
        rawEstimate({
          labour: [
            { id: "a", stage: "Milling", minutes: 10 },
            { id: "a", stage: "Design", minutes: 10 },
          ],
        }),
      "DUPLICATE_ID",
    );
  });
});

/** A closed job of the story: the maker's own Finish estimate, what was quoted, what it took. */
const job = (id: string, raw: number, quoted: number, actual: number): ClosedJob => ({
  id,
  quotedMinutesByStage: { Finish: quoted },
  rawMinutesByStage: { Finish: raw },
  actualMinutesByStage: { Finish: actual },
});

describe("suggestions that hold: the whole story", () => {
  // Three jobs quoted with no lesson: the maker estimates 100 minutes of finishing and it
  // takes 160 every time. 160 / 100 = 1.6.
  const before = [job("A", 100, 100, 160), job("B", 100, 100, 160), job("C", 100, 100, 160)];
  // The maker accepts 1.6. The next three jobs are quoted with it: 100 typed x 1.6 = 160
  // quoted, and they take about what was quoted: 158, 163 and 161 minutes.
  const withLesson = [job("D", 100, 160, 158), job("E", 100, 160, 163), job("F", 100, 160, 161)];
  // Then the shop gets faster: seven jobs, still quoted at 160, take 130 minutes, which is
  // 1.3 times the maker's own 100.
  const faster = ["G", "H", "I", "J", "K", "L", "M"].map((id) => job(id, 100, 160, 130));

  test("three closed jobs at 1.6 times the estimate: 1.6 is offered", () => {
    const r = suggestMultipliers(before, { inUse: {} });
    expect(r.suggestions).toHaveLength(1);
    expect(r.suggestions[0]).toMatchObject({
      stage: "Finish",
      multiplier: 1.6,
      ratios: [1.6, 1.6, 1.6],
      inUse: 1,
      worthOffering: true,
    });
  });

  test("with 1.6 in use and jobs still near 1.6 times the estimate, nothing is offered", () => {
    // Ratios to the estimate: 1.6, 1.6, 1.6, 1.58, 1.63, 1.61. Smallest to largest:
    // 1.58, 1.6, 1.6, 1.6, 1.61, 1.63; halfway between the two middle ones is 1.6.
    // 1.6 is the multiplier in use: within 5%, so nothing is offered.
    const r = suggestMultipliers([...before, ...withLesson], { inUse: { Finish: 1.6 } });
    expect(r.suggestions[0]).toMatchObject({
      multiplier: 1.6,
      ratios: [1.6, 1.6, 1.6, 1.58, 1.63, 1.61],
      inUse: 1.6,
      worthOffering: false,
    });
    expect(r.working[1]!.formula).toContain("in use now x 1.6, within 5%, so nothing is offered");
  });

  test("judged against the quoted minutes instead, the same jobs would offer to undo the lesson", () => {
    // The flaw this fixes. Against what was quoted, the jobs quoted with the lesson come out
    // near 1 (158/160 = 0.988, 163/160 = 1.019, 161/160 = 1.006), so the median of the six
    // falls to (1.019 + 1.6) / 2 = 1.309, and three more such jobs would bring it to about 1.
    const quotedOnly = [...before, ...withLesson].map((j) => ({
      id: j.id,
      quotedMinutesByStage: j.quotedMinutesByStage,
      actualMinutesByStage: j.actualMinutesByStage,
    }));
    const r = suggestMultipliers(quotedOnly, { inUse: { Finish: 1.6 } });
    expect(r.suggestions[0]).toMatchObject({ multiplier: 1.309, worthOffering: true });
    const onlyNew = suggestMultipliers(quotedOnly.slice(3));
    expect(onlyNew.suggestions[0]!.multiplier).toBe(1.006);
  });

  test("when jobs start taking 1.3 times the estimate, moving the lesson to 1.3 is offered", () => {
    // 13 ratios: seven 1.3, then 1.58, 1.6, 1.6, 1.6, 1.61, 1.63. The middle (7th) is 1.3.
    // |1.3 - 1.6| = 0.3, more than 5% of 1.6 (0.08): offered.
    const r = suggestMultipliers([...before, ...withLesson, ...faster], {
      inUse: { Finish: 1.6 },
    });
    expect(r.suggestions[0]).toMatchObject({
      multiplier: 1.3,
      inUse: 1.6,
      worthOffering: true,
    });
    // The number is what a raw estimate should be multiplied by: 100 typed x 1.3 = 130.
    const [line] = applyMultipliers([{ id: "n", stage: "Finish", minutes: 100 }], {
      Finish: r.suggestions[0]!.multiplier,
    });
    expect(line!.minutes).toBe(130);
  });
});

describe("close enough to the multiplier in use", () => {
  const three = (actual: number, raw = 100): ClosedJob[] =>
    ["A", "B", "C"].map((id) => job(id, raw, raw, actual));

  test("5% of the one in use, by default: 1.65 next to 1.6 is close, 1.69 is not", () => {
    // |1.65 - 1.6| = 0.05, 3.1% of 1.6. |1.69 - 1.6| = 0.09, 5.6% of 1.6.
    expect(suggestMultipliers(three(165), { inUse: { Finish: 1.6 } }).suggestions[0]).toMatchObject(
      { multiplier: 1.65, worthOffering: false },
    );
    expect(suggestMultipliers(three(169), { inUse: { Finish: 1.6 } }).suggestions[0]).toMatchObject(
      { multiplier: 1.69, worthOffering: true },
    );
  });

  test("exactly 5% away is still close enough", () => {
    // In use 2; median 2.1; |2.1 - 2| = 0.1 = 5% of 2.
    expect(suggestMultipliers(three(210), { inUse: { Finish: 2 } }).suggestions[0]).toMatchObject({
      multiplier: 2.1,
      worthOffering: false,
    });
  });

  test("with no multiplier in use (1), a stage near 1 is not offered; the limit can be set", () => {
    // 103 / 100 = 1.03: 3% from 1.
    const r = suggestMultipliers(three(103));
    expect(r.closeEnoughPercent).toBe(5);
    expect(r.suggestions[0]).toMatchObject({ multiplier: 1.03, inUse: 1, worthOffering: false });
    expect(
      suggestMultipliers(three(103), { closeEnoughPercent: 2 }).suggestions[0]!.worthOffering,
    ).toBe(true);
    expect(
      suggestMultipliers(three(103), { closeEnoughPercent: 0 }).suggestions[0]!.worthOffering,
    ).toBe(true);
    expect(
      suggestMultipliers(three(100), { closeEnoughPercent: 0 }).suggestions[0]!.worthOffering,
    ).toBe(false);
  });

  test("bad options throw INVALID_OPTION", () => {
    expectCode(
      () => suggestMultipliers(three(160), { inUse: { Finish: 0 } }),
      "INVALID_OPTION",
      "options.inUse.Finish",
    );
    expectCode(
      () => suggestMultipliers(three(160), { inUse: { Finish: 1.0001 } }),
      "INVALID_OPTION",
      "options.inUse.Finish",
    );
    expectCode(
      () => suggestMultipliers(three(160), { inUse: [] as unknown as Record<string, number> }),
      "INVALID_OPTION",
      "options.inUse",
    );
    expectCode(
      () => suggestMultipliers(three(160), { closeEnoughPercent: 101 }),
      "INVALID_OPTION",
      "options.closeEnoughPercent",
    );
  });

  test("a job with no estimate for a stage it quoted is judged on its quoted minutes", () => {
    // Old jobs (no rawMinutesByStage) next to new ones: each uses what it has.
    const old: ClosedJob = {
      id: "old",
      quotedMinutesByStage: { Finish: 100 },
      actualMinutesByStage: { Finish: 160 },
    };
    const r = suggestMultipliers([old, job("B", 100, 160, 160), job("C", 100, 160, 160)]);
    expect(r.suggestions[0]).toMatchObject({ multiplier: 1.6, ratios: [1.6, 1.6, 1.6] });
  });
});

describe("changeInCents", () => {
  test("after minus before, below zero when the price went down", () => {
    // $615.20 approved, the change comes to $850.00: +$234.80.
    expect(changeInCents(61520, 85000)).toBe(23480);
    expect(changeInCents(85000, 61520)).toBe(-23480);
    expect(changeInCents(100, 100)).toBe(0);
    expect(Object.is(changeInCents(0, 0), -0)).toBe(false);
  });

  test("checks both amounts like any other money", () => {
    expectCode(() => changeInCents(-1, 5), "NEGATIVE_MONEY", "beforeCents");
    expectCode(() => changeInCents(5, 1.5), "NON_INTEGER_CENTS", "afterCents");
  });
});

describe("the engine version", () => {
  test("is 1.1.0: suggestions can be judged against the maker's own estimate", () => {
    expect(ENGINE_VERSION).toBe("1.1.0");
  });
});
