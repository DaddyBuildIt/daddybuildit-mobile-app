import { describe, expect, it } from "vitest";
import { CUSTOMER_SOURCES, LOST_REASONS, OVER_REASONS } from "@benchbook/engine";
import {
  followUpOpenedNote,
  LOST_LABELS,
  lostLabel,
  openedLine,
  OVER_LABELS,
  overLabel,
  SOURCE_LABELS,
  sourceLabel,
} from "@/lib/facts";

describe("the words for the one-tap facts", () => {
  it.each([
    ["lost reasons", LOST_REASONS, LOST_LABELS],
    ["over reasons", OVER_REASONS, OVER_LABELS],
    ["customer sources", CUSTOMER_SOURCES, SOURCE_LABELS],
  ] as const)("has a label for every code on the %s list and no extra", (_name, list, labels) => {
    expect(Object.keys(labels).sort()).toEqual([...list].sort());
    for (const code of list) {
      const label = (labels as Record<string, string>)[code]!;
      expect(label.trim()).not.toBe("");
      // Plain words: no em or en dash.
      expect(label).not.toMatch(/[–—]/);
    }
  });

  it("uses the agreed words", () => {
    expect(LOST_LABELS.went_elsewhere).toBe("Went with someone else");
    expect(OVER_LABELS.underestimated).toBe("I quoted too little time");
    expect(SOURCE_LABELS.show_or_market).toBe("A show or market");
  });

  it("leaves out a code it does not know, and an empty one", () => {
    expect(lostLabel("price")).toBe("Price");
    expect(overLabel("rework")).toBe("Had to redo work");
    expect(sourceLabel("website")).toBe("My website");
    expect(lostLabel("nope")).toBeNull();
    expect(overLabel(null)).toBeNull();
    expect(sourceLabel(undefined)).toBeNull();
  });
});

describe("did the customer open it", () => {
  const tz = "America/New_York";
  it("says not opened yet", () => {
    expect(openedLine({ firstOpenedAt: null, lastOpenedAt: null, timesOpened: 0 }, tz)).toBe(
      "Not opened yet.",
    );
  });
  it("says how many times and when it was last opened, in the shop's time zone", () => {
    const line = openedLine(
      {
        firstOpenedAt: "2026-12-01T15:00:00Z",
        lastOpenedAt: "2026-12-03T21:10:00Z",
        timesOpened: 3,
      },
      tz,
    );
    expect(line).toBe("Opened 3 times. Last opened Dec 3, 2026, 4:10 PM.");
  });
  it("says once for one time", () => {
    const line = openedLine(
      {
        firstOpenedAt: "2026-12-03T21:10:00Z",
        lastOpenedAt: "2026-12-03T21:10:00Z",
        timesOpened: 1,
      },
      tz,
    );
    expect(line).toBe("Opened once, on Dec 3, 2026, 4:10 PM.");
  });
  it("writes the short note for a quote to follow up", () => {
    expect(followUpOpenedNote({ opened: false, daysSinceOpened: null })).toBe("Not opened yet");
    expect(followUpOpenedNote({ opened: true, daysSinceOpened: 0 })).toBe("Opened today");
    expect(followUpOpenedNote({ opened: true, daysSinceOpened: 1 })).toBe(
      "Opened yesterday, no answer yet",
    );
    expect(followUpOpenedNote({ opened: true, daysSinceOpened: 2 })).toBe(
      "Opened 2 days ago, no answer yet",
    );
  });
});
