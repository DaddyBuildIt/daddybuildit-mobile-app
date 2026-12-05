import { describe, expect, it } from "vitest";
import { formatDay, formatSavedAt, formatWithZone } from "@/lib/format-time";

const WINTER = "2026-12-05T15:42:06Z";
const SUMMER = "2026-07-05T15:42:06Z";

describe("formatWithZone", () => {
  it("shows the time in the zone asked for, with the zone named", () => {
    expect(formatWithZone(WINTER, "Pacific/Honolulu")).toBe("Dec 5, 2026, 5:42 AM HST");
    expect(formatWithZone(WINTER, "America/New_York")).toBe("Dec 5, 2026, 10:42 AM EST");
    expect(formatWithZone(SUMMER, "America/New_York")).toBe("Jul 5, 2026, 11:42 AM EDT");
    expect(formatWithZone(WINTER, "America/Chicago")).toBe("Dec 5, 2026, 9:42 AM CST");
    expect(formatWithZone(WINTER, "UTC")).toBe("Dec 5, 2026, 3:42 PM UTC");
  });

  it("crosses midnight into the zone's own day", () => {
    expect(formatWithZone("2026-12-06T03:30:00Z", "America/Los_Angeles")).toBe(
      "Dec 5, 2026, 7:30 PM PST",
    );
  });

  it("uses plain spaces only", () => {
    expect(formatWithZone(WINTER, "Pacific/Honolulu")).not.toMatch(/[\u202f\u00a0]/);
  });

  it("shows UTC, still named, for a zone this device does not know", () => {
    expect(formatWithZone(WINTER, "Not/A_Zone")).toBe("Dec 5, 2026, 3:42 PM UTC");
    expect(formatWithZone(WINTER, "")).toBe("Dec 5, 2026, 3:42 PM UTC");
  });
});

describe("formatSavedAt and formatDay", () => {
  it("show the shop's own clock and day", () => {
    expect(formatSavedAt(WINTER, "America/New_York").replace(/\u202f/g, " ")).toBe(
      "Dec 5, 2026, 10:42 AM",
    );
    expect(formatDay("2026-12-06T03:30:00Z", "America/Los_Angeles")).toBe("Dec 5, 2026");
    expect(formatDay("2026-12-06T03:30:00Z", "UTC")).toBe("Dec 6, 2026");
  });

  it("do not throw for a zone this device does not know", () => {
    expect(typeof formatSavedAt(WINTER, "Not/A_Zone")).toBe("string");
    expect(typeof formatDay(WINTER, "Not/A_Zone")).toBe("string");
  });
});
