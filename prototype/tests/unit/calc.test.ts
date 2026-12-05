import { describe, expect, it } from "vitest";
import {
  applyTaught,
  computeJobCloseout,
  computeRate,
  draftFromVersion,
  formatCents,
  lockVersion,
  plainError,
  quoteFromDraft,
  sha256Hex,
  suggestionsForKind,
} from "../../src/calc";
import { canonicalizeQuote, ENGINE_VERSION } from "@benchbook/engine";
import { buildSample } from "../../src/sample";
import { defaultRate } from "../../src/store-defaults";
import type { Job, QuoteDraft } from "../../src/types";

const WORKED = {
  ...defaultRate(),
  overheadMonthly: "1100",
  payYear: "55000",
  helperYear: "",
  weeks: "48",
  hours: "40",
  billable: "50",
};

function table(): QuoteDraft {
  return {
    materials: [
      { id: "m1", name: "Walnut", qty: "42.5", unit: "board_foot", cost: "14.00", waste: "20" },
    ],
    labour: [
      { id: "l1", stage: "Sanding", hours: "5", minutes: "33" },
      { id: "l2", stage: "Joinery", hours: "12", minutes: "0" },
    ],
    extras: [{ id: "e1", name: "Delivery", amount: "150" }],
    margin: "35",
    rounding: "five_dollars",
    deposit: "50",
    includes: "",
    taught: false,
    taughtNote: "",
  };
}

describe("shop rate", () => {
  it("the worked example gives $71.04 an hour, $13.75 overhead and $57.29 pay", () => {
    const r = computeRate(WORKED);
    expect(formatCents(r.rateCents)).toBe("$71.04");
    expect(formatCents(r.overheadPerHourCents)).toBe("$13.75");
    expect(formatCents(r.payPerHourCents)).toBe("$57.29");
    expect(r.working.length).toBeGreaterThan(3);
  });

  it("says what is wrong in plain words", () => {
    expect(() => computeRate({ ...WORKED, payYear: "" })).toThrow();
    try {
      computeRate({ ...WORKED, weeks: "abc" });
    } catch (e) {
      const p = plainError(e);
      expect(p.field).toBe("weeks");
      expect(p.message).not.toMatch(/NOT_A_NUMBER|Error|at /);
    }
    expect(plainError(new TypeError("boom")).message).not.toContain("boom");
  });
});

describe("quote and fingerprint", () => {
  it("prices a quote through the engine", () => {
    const { result } = quoteFromDraft(table(), 7104);
    expect(result.priceCents % 500).toBe(0);
    expect(result.depositCents).not.toBeNull();
  });

  it("the frozen version fingerprint is stable and matches the engine's canonical text", async () => {
    const quote = { jobName: "Walnut table", description: "", versions: [] };
    const a = await lockVersion(quote, table(), 7104, "2026-12-05T12:00:00.000Z");
    const b = await lockVersion(quote, table(), 7104, "2030-01-01T00:00:00.000Z");
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(a.canonical).toBe(canonicalizeQuote(a.input));
    expect(a.fingerprint).toBe(await sha256Hex(a.canonical));
    expect(a.engineVersion).toBe(ENGINE_VERSION);
    // A different price changes the fingerprint.
    const other = table();
    other.margin = "40";
    const c = await lockVersion(quote, other, 7104, "2026-12-05T12:00:00.000Z");
    expect(c.fingerprint).not.toBe(a.fingerprint);
    // The customer copy carries no cost fields.
    const text = JSON.stringify(a.customer);
    expect(text).not.toMatch(/cost|hours|margin|markup|rate/i);
  });

  it("editing a locked version gives back the same quote as a draft", async () => {
    const quote = { jobName: "T", description: "", versions: [] };
    const v = await lockVersion(quote, table(), 7104, "2026-12-05T12:00:00.000Z");
    const again = quoteFromDraft(draftFromVersion(v), 7104);
    expect(again.result.priceCents).toBe(v.result.priceCents);
    expect(canonicalizeQuote(again.input)).toBe(v.canonical);
  });
});

describe("close-out", () => {
  const rate = computeRate(WORKED);
  const job = (): Job => ({
    id: "jx",
    quoteId: null,
    versionN: null,
    name: "Example",
    kind: "Small piece",
    startedAt: "2026-12-05T12:00:00.000Z",
    status: "open",
    quotedStages: [{ stage: "Joinery", minutes: 1500 }],
    quotedMaterialsCents: 40000,
    quotedExtrasCents: 5000,
    quotedPriceCents: 185000,
    depositDueCents: null,
    entries: [
      {
        id: "t1",
        stage: "Joinery",
        seconds: 20 * 3600,
        date: "2026-12-01",
        note: "",
        source: "hand",
        at: "x",
      },
      {
        id: "t2",
        stage: "Finish",
        seconds: 8 * 3600,
        date: "2026-12-02",
        note: "",
        source: "hand",
        at: "x",
      },
    ],
    expenses: [
      { id: "x1", what: "Lumber", cents: 42000, type: "materials", date: "2026-12-01", at: "x" },
      { id: "x2", what: "Hardware", cents: 9000, type: "other", date: "2026-12-01", at: "x" },
    ],
    deposits: [],
    closeout: null,
    updatedAt: "x",
  });

  it("price $1,850, materials $420, other $90, fee 3%, 28 hours gives $32.13 an hour", () => {
    const view = computeJobCloseout(job(), 185000, 3, rate);
    expect(view.check).not.toBeNull();
    expect(formatCents(view.check!.leftOverPerHourCents)).toBe("$32.13");
    expect(view.check!.priceToHitCents).toBe(257641);
    expect(view.closeout.stages.map((s) => s.stage)).toEqual(["Joinery", "Finish"]);
  });

  it("asks for time when none was logged", () => {
    const j = job();
    j.entries = [];
    const view = computeJobCloseout(j, 185000, 3, rate);
    expect(view.check).toBeNull();
    expect(view.checkMessage).toMatch(/time/i);
  });
});

describe("the made-up shop", () => {
  it("runs cleanly through the engine and offers suggestions", async () => {
    let n = 0;
    const state = await buildSample(() =>
      new Date(Date.UTC(2026, 11, 5, 12, 0, n++)).toISOString(),
    );
    expect(state.shop.mode).toBe("sample");
    expect(Object.values(state.quotes).filter((q) => !q.approvedAt && !q.lostAt)).toHaveLength(2);
    const open = Object.values(state.jobs).filter((j) => j.status === "open");
    expect(open).toHaveLength(1);
    expect(open[0]!.entries.length).toBeGreaterThan(0);
    const closed = Object.values(state.jobs).filter((j) => j.status === "closed");
    expect(closed).toHaveLength(4);
    expect(new Set(closed.map((j) => j.kind))).toEqual(new Set(["Dining table"]));
    for (const q of Object.values(state.quotes)) {
      if (q.draft) {
        const r = computeRate(state.shop.rate);
        expect(quoteFromDraft(q.draft, r.rateCents).result.priceCents).toBeGreaterThan(0);
      }
      for (const v of q.versions) expect(v.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    }
    const s = suggestionsForKind(state, "Dining table");
    expect(s).not.toBeNull();
    const sanding = s!.suggestions.find((x) => x.stage === "Sanding");
    expect(sanding?.multiplier).toBe(1.4);
    expect(sanding?.jobIds).toHaveLength(4);
    expect(suggestionsForKind(state, "Bookshelf")).toBeNull();
  });

  it("applies accepted multipliers only through the engine, and says what changed", () => {
    const { draft, changes } = applyTaught(table(), { Sanding: 1.4 });
    expect(changes).toEqual([
      { stage: "Sanding", beforeMinutes: 333, afterMinutes: 466, multiplier: 1.4 },
    ]);
    expect(draft.labour[0]).toMatchObject({ hours: "7", minutes: "46" });
    expect(draft.labour[1]).toMatchObject({ hours: "12", minutes: "0" });
    expect(draft.taught).toBe(true);
  });
});
