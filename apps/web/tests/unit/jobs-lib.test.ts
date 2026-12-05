import { describe, expect, it } from "vitest";
import {
  DEFAULT_STAGE,
  formatSpentOn,
  isRealDay,
  jobStageKeys,
  quotedMinutesByStage,
  stageStanding,
  todayIn,
} from "@/lib/jobs";

describe("jobStageKeys", () => {
  it("puts the kind's stages first, in its order, then the quoted stages it lacks", () => {
    expect(
      jobStageKeys(["Design", "Milling", "Finish"], [{ stage: "Sanding" }, { stage: "Milling" }]),
    ).toEqual(["Design", "Milling", "Finish", "Sanding"]);
  });
  it("uses the quoted stages when there is no kind, once each", () => {
    expect(jobStageKeys([], [{ stage: "A" }, { stage: "B" }, { stage: "A" }])).toEqual(["A", "B"]);
  });
  it("gives one stage, Work, when there is nothing", () => {
    expect(jobStageKeys([], [])).toEqual([DEFAULT_STAGE]);
    expect(DEFAULT_STAGE).toBe("Work");
  });
  it("ignores blanks", () => {
    expect(jobStageKeys(["", "Design"], [{ stage: "" }])).toEqual(["Design"]);
  });
});

describe("quotedMinutesByStage", () => {
  it("adds the lines of one stage and keeps whole minutes", () => {
    expect(
      quotedMinutesByStage([
        { stage: "Design", minutes: 60 },
        { stage: "Milling", minutes: 90 },
        { stage: "Milling", minutes: 30.4 },
      ]),
    ).toEqual({ Design: 60, Milling: 120 });
    expect(quotedMinutesByStage([{ stage: "A", minutes: 10.5 }])).toEqual({ A: 11 });
    expect(quotedMinutesByStage([])).toEqual({});
  });
});

describe("stageStanding", () => {
  it("says how far over, in hours and minutes", () => {
    expect(stageStanding(60, 190)).toEqual({ text: "2 h 10 min over", tone: "warn" });
    expect(stageStanding(60, 61)).toEqual({ text: "1 min over", tone: "warn" });
  });
  it("says how much is left, or that it is right on the quote", () => {
    expect(stageStanding(150, 20)).toEqual({ text: "2 h 10 min left", tone: "good" });
    expect(stageStanding(150, 0)).toEqual({ text: "2 h 30 min left", tone: "good" });
    expect(stageStanding(60, 60)).toEqual({ text: "Right on the quote", tone: "good" });
  });
  it("says so when a stage was not quoted", () => {
    expect(stageStanding(0, 45)).toEqual({ text: "Not in the quote", tone: "warn" });
    expect(stageStanding(0, 0)).toEqual({ text: "Not in the quote", tone: "neutral" });
  });
  it("never shows decimal hours", () => {
    for (const [q, l] of [
      [100, 7],
      [7, 100],
      [333, 334],
    ] as const) {
      expect(stageStanding(q, l).text).not.toMatch(/\d\.\d/);
    }
  });
});

describe("days", () => {
  it("knows a real day from an impossible one", () => {
    expect(isRealDay("2026-12-05")).toBe(true);
    expect(isRealDay("2028-02-29")).toBe(true);
    expect(isRealDay("2027-02-29")).toBe(false);
    expect(isRealDay("2026-13-01")).toBe(false);
    expect(isRealDay("2026-1-5")).toBe(false);
    expect(isRealDay("")).toBe(false);
  });
  it("writes a plain day with no time zone shift", () => {
    expect(formatSpentOn("2026-12-01")).toBe("Dec 1, 2026");
    expect(formatSpentOn("nonsense")).toBe("nonsense");
  });
  it("finds today in the shop's time zone", () => {
    const at = new Date("2026-12-06T02:30:00Z");
    expect(todayIn("America/New_York", at)).toBe("2026-12-05");
    expect(todayIn("UTC", at)).toBe("2026-12-06");
    expect(todayIn("Not/AZone", at)).toBe("2026-12-06");
  });
});
