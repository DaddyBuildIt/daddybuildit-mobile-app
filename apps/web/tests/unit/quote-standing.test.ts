import { describe, expect, it } from "vitest";
import { standingOf } from "@/lib/quote-standing";

const base = { approvedAt: null, canApprove: false, approvedByShop: false, what: "quote" } as const;

describe("what the customer's page says about where a quote stands", () => {
  it("shows the customer's own approval first, whatever else is true", () => {
    for (const canApprove of [true, false]) {
      for (const approvedByShop of [true, false]) {
        expect(
          standingOf({ ...base, approvedAt: "2026-12-05T15:00:00Z", canApprove, approvedByShop }),
        ).toEqual({ kind: "approved" });
      }
    }
  });

  it("shows the form when approving would work, with no note when the shop did not mark it", () => {
    expect(standingOf({ ...base, canApprove: true })).toEqual({ kind: "form", note: null });
  });

  it("keeps the form and adds the line when the shop also marked it approved", () => {
    expect(standingOf({ ...base, canApprove: true, approvedByShop: true })).toEqual({
      kind: "form",
      note: "The shop marked this quote as approved.",
    });
  });

  it("no form and the shop's line when the shop marked it and approving cannot work", () => {
    expect(standingOf({ ...base, approvedByShop: true })).toEqual({
      kind: "closed",
      note: "The shop marked this quote as approved.",
    });
  });

  it("no form and an honest line when it cannot be approved for another reason", () => {
    expect(standingOf(base)).toEqual({
      kind: "closed",
      note: "This quote is not open for approval right now. Ask the shop if you have questions.",
    });
  });

  it("says change for a change to a job, and uses no em or en dash", () => {
    const notes = [
      standingOf({ ...base, what: "change", approvedByShop: true }),
      standingOf({ ...base, what: "change" }),
      standingOf({ ...base, what: "change", canApprove: true, approvedByShop: true }),
    ].map((s) => (s.kind === "approved" ? "" : (s.note ?? "")));
    expect(notes[0]).toBe("The shop marked this change as approved.");
    expect(notes[1]).toContain("This change is not open for approval right now.");
    for (const n of notes) expect(n).not.toMatch(/[–—]/);
  });
});
