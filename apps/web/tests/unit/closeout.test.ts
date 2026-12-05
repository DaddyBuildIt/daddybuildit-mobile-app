import { computeCloseout } from "@benchbook/engine";
import { describe, expect, it } from "vitest";
import {
  gapTone,
  jobStanding,
  listWords,
  moneyGapText,
  nearStageText,
  multiplierText,
  perHourText,
  readMultiplier,
  readSnapshot,
  skippedText,
  standingText,
  suggestionSentence,
  timeGapText,
  tooFewText,
} from "@/lib/closeout";

const gaps = (actual: Record<string, number>, spent = { materials: 0, extras: 0 }) => ({
  closeout: computeCloseout({
    priceCents: 100_000,
    quotedMinutesByStage: { Design: 60, Milling: 120 },
    quotedMaterialsCents: 20_000,
    quotedExtrasCents: 5_000,
    actualMinutesByStage: actual,
    actualMaterialsCents: spent.materials,
    actualExtrasCents: spent.extras,
  }),
});

describe("words for gaps", () => {
  it("names time over, under and on the quote", () => {
    expect(timeGapText(40)).toBe("40 min over");
    expect(timeGapText(-65)).toBe("1 h 5 min under");
    expect(timeGapText(0)).toBe("On the quote");
  });

  it("names money over, under and on the quote", () => {
    expect(moneyGapText(6000)).toBe("$60.00 over");
    expect(moneyGapText(-1200)).toBe("$12.00 under");
    expect(moneyGapText(0)).toBe("On the quote");
  });

  it("gives a tone and an hourly sentence for losing money and for no time", () => {
    expect(gapTone(1)).toBe("warn");
    expect(gapTone(-1)).toBe("good");
    expect(gapTone(0)).toBe("neutral");
    expect(perHourText(3213)).toBe("$32.13 an hour");
    expect(perHourText(-1200)).toBe("-$12.00 an hour");
    expect(perHourText(null)).toBe("No time was logged");
  });

  it("writes a multiplier without trailing zeros", () => {
    expect(multiplierText(1.3)).toBe("1.3");
    expect(multiplierText(1.175)).toBe("1.175");
    expect(multiplierText(2)).toBe("2");
  });

  it("lists things in plain words", () => {
    expect(listWords([])).toBe("");
    expect(listWords(["Milling"])).toBe("Milling");
    expect(listWords(["Milling", "materials"])).toBe("Milling and materials");
    expect(listWords(["Milling", "materials", "extras"])).toBe("Milling, materials and extras");
  });
});

describe("is the job on track", () => {
  it("says nothing is logged when nothing is", () => {
    const s = jobStanding(gaps({}), false);
    expect(s.state).toBe("no_time");
    expect(standingText(s)).toContain("Nothing is logged yet");
  });

  it("is on track when nothing is past the quote", () => {
    const s = jobStanding(
      gaps({ Design: 30, Milling: 120 }, { materials: 10_000, extras: 0 }),
      true,
    );
    expect(s.state).toBe("on_track");
    expect(standingText(s)).toBe("On track. Nothing is over the quote so far.");
  });

  it("names what is over: stages, materials and extras", () => {
    const s = jobStanding(
      gaps({ Design: 90, Milling: 120 }, { materials: 25_000, extras: 6_000 }),
      true,
    );
    expect(s.state).toBe("over");
    expect(standingText(s)).toBe("Over the quote so far: Design, materials and extras.");
  });

  it("counts time on a stage the quote did not have as over", () => {
    const s = jobStanding(gaps({ Design: 10, Carving: 20 }), true);
    expect(s).toEqual({ state: "over", over: ["Carving"] });
  });

  it("is on track with only expenses spent and none over", () => {
    expect(jobStanding(gaps({}, { materials: 100, extras: 0 }), true).state).toBe("on_track");
  });
});

describe("suggestion words", () => {
  it("says it plainly", () => {
    expect(suggestionSentence("Milling", 1.3, 4)).toBe(
      "Milling took 1.3 times your own estimate, over 4 closed jobs.",
    );
    expect(suggestionSentence("Finish", 0.8, 1)).toContain("0.8 times");
    expect(suggestionSentence("Finish", 1, 3)).toBe(
      "Finish took about your own estimate, over 3 closed jobs.",
    );
    expect(suggestionSentence("Milling", 3, 3, true)).toContain("held to a sensible limit");
  });

  it("explains why a stage has no suggestion yet", () => {
    expect(tooFewText("Finish", 2, 3)).toBe(
      "Finish: 2 jobs with time logged on it so far. It takes 3 before there is a suggestion.",
    );
    expect(tooFewText("Finish", 0, 3)).toContain("no job");
    expect(skippedText("Milling", ["Table one"])).toBe(
      "Milling: left out 1 job that quoted it but logged no time on it (Table one).",
    );
  });

  it("reads a typed multiplier exactly", () => {
    expect(readMultiplier("1.2")).toEqual({ value: 1.2 });
    expect(readMultiplier(" 2 ")).toEqual({ value: 2 });
    expect(readMultiplier("0.1")).toEqual({ value: 0.1 });
    expect(readMultiplier("10")).toEqual({ value: 10 });
    expect(readMultiplier("").error).toBe("Type a number, like 1.2.");
    expect(readMultiplier("abc").error).toBe("Use numbers only, like 1.2.");
    expect(readMultiplier("-1").error).toBe("Use numbers only, like 1.2.");
    expect(readMultiplier("1.2345").error).toBe("Use at most 3 decimal places.");
    expect(readMultiplier("0.05").error).toBe("Use a number from 0.1 to 10.");
    expect(readMultiplier("11").error).toBe("Use a number from 0.1 to 10.");
  });
});

describe("reading a stored snapshot", () => {
  const good = {
    v: 1,
    priceCents: 100,
    closeout: { stages: [], working: [] },
    quotedMaterialsCents: 0,
    quotedExtrasCents: 0,
    actualMaterialsCents: 0,
    actualExtrasCents: 0,
    actualCostCents: 0,
    check: null,
    kind: null,
  };

  it("accepts the shape it writes", () => {
    expect(readSnapshot(good)).not.toBeNull();
  });

  it("gives null for anything else, never a guess", () => {
    expect(readSnapshot(null)).toBeNull();
    expect(readSnapshot({})).toBeNull();
    expect(readSnapshot({ ...good, v: 2 })).toBeNull();
    expect(readSnapshot({ ...good, closeout: {} })).toBeNull();
    expect(readSnapshot({ ...good, priceCents: "100" })).toBeNull();
    expect(readSnapshot("text")).toBeNull();
  });
});

describe("a job getting close to its quoted time", () => {
  // Quoted Design 60 and Milling 120 minutes. 80 percent of Milling is 96 minutes.
  it("is close when a stage has used 80 percent, and names it", () => {
    const s = jobStanding(gaps({ Design: 10, Milling: 102 }), true, true);
    expect(s.state).toBe("close");
    if (s.state !== "close") return;
    // 102 x 100 / 120 = 85.
    expect(s.near).toEqual([
      { stage: "Milling", percent: 85, quotedMinutes: 120, actualMinutes: 102 },
    ]);
    expect(nearStageText(s.near[0]!)).toBe(
      "Milling is at 85% of its quoted time (1 h 42 min of 2 h).",
    );
    expect(standingText(s)).toBe("Nothing is over the quote yet, but some time is close to it.");
  });

  it("is not close one minute under the line, and 96 minutes is exactly on it", () => {
    expect(jobStanding(gaps({ Milling: 95 }), true, true).state).toBe("on_track");
    expect(jobStanding(gaps({ Milling: 96 }), true, true).state).toBe("close");
  });

  it("keeps the over wording as it is at and past 100 percent", () => {
    expect(jobStanding(gaps({ Milling: 120 }), true, true).state).toBe("close");
    const over = jobStanding(gaps({ Milling: 121 }), true, true);
    expect(over).toEqual({ state: "over", over: ["Milling"] });
    expect(standingText(over)).toBe("Over the quote so far: Milling.");
  });

  it("still names a close stage on a job that is over somewhere else", () => {
    const s = jobStanding(gaps({ Design: 70, Milling: 100 }), true, true);
    expect(s.state).toBe("over");
    expect(s.over).toEqual(["Design"]);
    expect("near" in s && s.near?.map((n) => n.stage)).toEqual(["Milling"]);
  });

  it("says nothing about being close unless the job is still running", () => {
    expect(jobStanding(gaps({ Milling: 102 }), true).state).toBe("on_track");
    expect(jobStanding(gaps({ Milling: 102 }), true, false).state).toBe("on_track");
  });
});
