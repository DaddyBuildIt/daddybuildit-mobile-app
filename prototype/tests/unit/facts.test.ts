import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CUSTOMER_SOURCES, LOST_REASONS, OVER_REASONS } from "@benchbook/engine";
import { buildExport, exportText, parseExport } from "../../src/exportdata";
import {
  LOST_LABELS,
  LOST_OPTIONS,
  OVER_LABELS,
  OVER_OPTIONS,
  SOURCE_LABELS,
  SOURCE_OPTIONS,
} from "../../src/labels";
import { computeNumbers, jobRanOver, quoteState } from "../../src/numbers";
import { STATE_KEY, Store, memoryLocal } from "../../src/store";
import { ShapeError, parseQuote, parseState } from "../../src/validate";

const TODAY = new Date(2026, 11, 5, 12);

function clockFrom(start: number) {
  let t = start;
  return () => new Date(t++);
}

function readyStore() {
  const store = new Store(memoryLocal(), clockFrom(Date.UTC(2026, 11, 5, 12)));
  store.beginShop();
  store.setRateInput("overheadMonthly", "1100");
  store.setRateInput("payYear", "55000");
  return store;
}

/** A locked quote of 4 quoted hours of Joinery. */
async function lockedQuote(store: Store, name = "Test table") {
  const q = store.createQuote();
  const quote = store.state.quotes[q.id]!;
  quote.jobName = name;
  quote.draft!.materials.push({
    id: "m1",
    name: "Oak",
    qty: "10",
    unit: "board_foot",
    cost: "8",
    waste: "10",
  });
  quote.draft!.labour.push({ id: "l1", stage: "Joinery", hours: "4", minutes: "0" });
  store.commit([`q:${q.id}`]);
  await store.lockQuote(q.id);
  return q.id;
}

async function startedJob(store: Store, name = "Job") {
  const id = await lockedQuote(store, name);
  store.approveQuote(id);
  return { quoteId: id, job: store.startJob(id)! };
}

describe("the words for each code", () => {
  it("has a label for every code on each engine list, and no extra label", () => {
    expect(Object.keys(LOST_LABELS).sort()).toEqual([...LOST_REASONS].sort());
    expect(Object.keys(OVER_LABELS).sort()).toEqual([...OVER_REASONS].sort());
    expect(Object.keys(SOURCE_LABELS).sort()).toEqual([...CUSTOMER_SOURCES].sort());
  });

  it("offers the choices in the engine's order with the agreed words", () => {
    expect(LOST_OPTIONS.map(([c]) => c)).toEqual([...LOST_REASONS]);
    expect(OVER_OPTIONS.map(([c]) => c)).toEqual([...OVER_REASONS]);
    expect(SOURCE_OPTIONS.map(([c]) => c)).toEqual([...CUSTOMER_SOURCES]);
    expect(LOST_OPTIONS.map(([, t]) => t)).toEqual([
      "Price",
      "Timing",
      "Went with someone else",
      "Never answered",
      "Changed their mind",
      "Other",
    ]);
    expect(OVER_OPTIONS.map(([, t]) => t)).toEqual([
      "I quoted too little time",
      "The customer changed things",
      "Materials",
      "Had to redo work",
      "Interruptions",
      "Other",
    ]);
    expect(SOURCE_OPTIONS.map(([, t]) => t)).toEqual([
      "Word of mouth",
      "Repeat customer",
      "My website",
      "Social media",
      "A marketplace",
      "A show or market",
      "Other",
    ]);
  });
});

describe("marking a quote lost", () => {
  it("can be done with no reason, and shows as lost, not won", async () => {
    const store = readyStore();
    const id = await lockedQuote(store);
    expect(quoteState(store.state.quotes[id]!)).toBe("sent");
    expect(store.markLost(id, null)).toBe(true);
    const q = store.state.quotes[id]!;
    expect(q.lostAt).toBeTruthy();
    expect(q.lostReason).toBeNull();
    expect(quoteState(q)).toBe("declined");
  });

  it("keeps the reason, and takes it back with the quote", async () => {
    const store = readyStore();
    const id = await lockedQuote(store);
    store.markLost(id, "price");
    expect(store.state.quotes[id]!.lostReason).toBe("price");
    store.reopenLost(id);
    expect(store.state.quotes[id]!.lostAt).toBeUndefined();
    expect(store.state.quotes[id]!.lostReason).toBeUndefined();
    store.markLost(id, "timing");
    store.approveQuote(id);
    expect(store.state.quotes[id]!.lostAt).toBeUndefined();
    expect(quoteState(store.state.quotes[id]!)).toBe("approved");
  });

  it("is cleared when the quote goes back to a draft for a new version", async () => {
    const store = readyStore();
    const id = await lockedQuote(store);
    store.markLost(id, "other");
    store.editLocked(id);
    expect(store.state.quotes[id]!.lostAt).toBeUndefined();
    expect(store.state.quotes[id]!.lostReason).toBeUndefined();
  });

  it("refuses a draft, an approved quote and a quote with a job", async () => {
    const store = readyStore();
    const draft = store.createQuote();
    expect(store.markLost(draft.id, null)).toBe(false);
    const { quoteId } = await startedJob(store);
    expect(store.markLost(quoteId, "price")).toBe(false);
    expect(store.markLost("qnothere", null)).toBe(false);
  });
});

describe("why a job ran over", () => {
  it("asks only when the logged minutes are more than the quoted minutes", async () => {
    const store = readyStore();
    const { job } = await startedJob(store);
    expect(jobRanOver(job)).toBe(false);
    store.addTime(job.id, "Joinery", 4 * 3600, "2026-12-05", "");
    expect(jobRanOver(job)).toBe(false);
    store.addTime(job.id, "Joinery", 60, "2026-12-05", "");
    expect(jobRanOver(job)).toBe(true);
  });

  it("compares over every stage, not stage by stage", async () => {
    const store = readyStore();
    const { job } = await startedJob(store);
    store.addTime(job.id, "Sanding", 3600, "2026-12-05", "");
    store.addTime(job.id, "Joinery", 2 * 3600, "2026-12-05", "");
    // 3 hours logged against 4 quoted: not over, though Sanding has no quoted time.
    expect(jobRanOver(job)).toBe(false);
  });

  it("saves the reason with the close-out, or nothing when none is given", async () => {
    const store = readyStore();
    const a = await startedJob(store, "A");
    store.addTime(a.job.id, "Joinery", 6 * 3600, "2026-12-05", "");
    expect(store.finishJob(a.job.id, 185000, 0, "rework")).toBe(true);
    expect(store.state.jobs[a.job.id]!.closeout!.overReason).toBe("rework");
    const b = await startedJob(store, "B");
    store.addTime(b.job.id, "Joinery", 6 * 3600, "2026-12-05", "");
    expect(store.finishJob(b.job.id, 185000, 0)).toBe(true);
    expect(store.state.jobs[b.job.id]!.closeout).not.toHaveProperty("overReason");
  });
});

describe("where a customer came from", () => {
  it("is optional, can be set and can be cleared", async () => {
    const store = readyStore();
    const id = await lockedQuote(store);
    expect(store.state.quotes[id]!.customerSource).toBeUndefined();
    store.setCustomerSource(id, "social");
    expect(store.state.quotes[id]!.customerSource).toBe("social");
    store.setCustomerSource(id, null);
    expect(store.state.quotes[id]!.customerSource).toBeUndefined();
  });
});

describe("saved data", () => {
  it("accepts only codes on the lists", async () => {
    const store = readyStore();
    const id = await lockedQuote(store);
    store.markLost(id, "price");
    store.setCustomerSource(id, "repeat");
    const good = JSON.parse(JSON.stringify(store.state.quotes[id]));
    expect(parseQuote(good).lostReason).toBe("price");
    expect(parseQuote(good).customerSource).toBe("repeat");
    for (const [field, bad] of [
      ["lostReason", "rude"],
      ["lostReason", 4],
      ["customerSource", "billboard"],
      ["lostAt", 7],
    ] as const) {
      expect(() => parseQuote({ ...good, [field]: bad })).toThrow(ShapeError);
    }
    // A reason from the wrong list is refused too.
    expect(() => parseQuote({ ...good, lostReason: "materials" })).toThrow(ShapeError);
  });

  it("accepts only over reasons on the list in a close-out", async () => {
    const store = readyStore();
    const { job } = await startedJob(store);
    store.addTime(job.id, "Joinery", 6 * 3600, "2026-12-05", "");
    store.finishJob(job.id, 185000, 0, "materials");
    const state = JSON.parse(JSON.stringify(store.state));
    expect(parseState(state).jobs[job.id]!.closeout!.overReason).toBe("materials");
    state.jobs[job.id].closeout.overReason = "price";
    expect(() => parseState(state)).toThrow(ShapeError);
  });

  it("opens data saved before these facts, unchanged and with no new keys", () => {
    for (const name of ["sample", "real"]) {
      const raw = readFileSync(join(__dirname, "fixtures", `state-v1-${name}.json`), "utf8");
      const local = memoryLocal();
      local.set(STATE_KEY, raw);
      const store = new Store(local);
      expect(store.hasData).toBe(true);
      expect(store.state).toEqual(JSON.parse(raw));
      for (const q of Object.values(store.state.quotes)) {
        expect(q).not.toHaveProperty("lostAt");
        expect(q).not.toHaveProperty("lostReason");
        expect(q).not.toHaveProperty("customerSource");
      }
      for (const j of Object.values(store.state.jobs)) {
        expect(j.closeout ?? {}).not.toHaveProperty("overReason");
      }
      // The numbers read it, with nothing lost and no reasons given.
      const n = computeNumbers(store.state, TODAY);
      expect(n.quotes!.lost).toBe(0);
      expect(n.lostReasons!.lost).toBe(0);
      expect(n.overReasons!.ranOver).toBe(n.overReasons!.noReason.jobs);
      expect(n.winsBySource!.bySource.every((s) => s.won === 0 && s.lost === 0)).toBe(true);
    }
  });

  it("keeps the new fields through an export and a restore", async () => {
    const store = new Store(memoryLocal(), clockFrom(Date.UTC(2026, 11, 5, 12)));
    await store.loadSample();
    const text = exportText(store.state, "1.0.0", "2026-12-05T12:00:00.000Z");
    const doc = buildExport(store.state, "1.0.0", "x");
    expect(doc.quotes.filter((q) => q.lostAt)).toHaveLength(2);
    expect(doc.quotes.some((q) => q.lostReason === "price")).toBe(true);
    expect(doc.quotes.some((q) => q.customerSource === "word_of_mouth")).toBe(true);
    expect(doc.jobs.some((j) => j.closeout?.overReason === "underestimated")).toBe(true);
    const back = parseExport(text);
    expect(back.quotes).toEqual(store.state.quotes);
    expect(back.jobs).toEqual(store.state.jobs);
    expect(() =>
      parseExport(
        JSON.stringify({
          ...JSON.parse(text),
          quotes: doc.quotes.map((q) => ({ ...q, lostReason: q.lostReason ? "nope" : null })),
        }),
      ),
    ).toThrow(ShapeError);
  });
});

describe("the numbers, with quotes that can be lost", () => {
  it("counts lost quotes, their reasons and the money, and a win rate from the engine", async () => {
    const store = readyStore();
    const a = await lockedQuote(store, "A");
    const b = await lockedQuote(store, "B");
    const c = await lockedQuote(store, "C");
    await lockedQuote(store, "D");
    store.markLost(a, "price");
    store.markLost(b, null);
    store.approveQuote(c);
    const n = computeNumbers(store.state, TODAY);
    expect(n.quotes).toMatchObject({ won: 1, lost: 2, waiting: 1, winRatePercent: 33 });
    const price = store.state.quotes[a]!.versions[0]!.result.priceCents;
    expect(n.lostReasons!.lost).toBe(2);
    expect(n.lostReasons!.lostValueCents).toBe(price * 2);
    expect(n.lostReasons!.byReason.find((r) => r.reason === "price")).toMatchObject({
      quotes: 1,
      valueCents: price,
    });
    expect(n.lostReasons!.noReason).toMatchObject({ quotes: 1, valueCents: price });
  });

  it("gives no win rate, not zero, when nothing is won or lost", async () => {
    const store = readyStore();
    await lockedQuote(store);
    const n = computeNumbers(store.state, TODAY);
    expect(n.quotes!.winRatePercent).toBeNull();
    expect(n.winsBySource!.noSource.winRatePercent).toBeNull();
  });

  it("counts a quote that has a job as won, whatever else it says, and never reads its reason", async () => {
    const store = readyStore();
    const { quoteId } = await startedJob(store);
    const q = store.state.quotes[quoteId]!;
    q.lostAt = "2026-12-01T00:00:00.000Z";
    q.lostReason = "price";
    q.approvedAt = null;
    expect(quoteState(q)).toBe("approved");
    const n = computeNumbers(store.state, TODAY);
    expect(n.quotes).toMatchObject({ won: 1, lost: 0 });
    expect(n.lostReasons!.lost).toBe(0);
    expect(n.lostReasons!.byReason.every((r) => r.quotes === 0)).toBe(true);
    expect(n.winsBySource!.noSource).toMatchObject({ won: 1, lost: 0, winRatePercent: 100 });
  });

  it("counts where work comes from: won and lost, money won, win rate", async () => {
    const store = readyStore();
    const won = await lockedQuote(store, "Won");
    const lost = await lockedQuote(store, "Lost");
    const nobody = await lockedQuote(store, "Nobody");
    store.setCustomerSource(won, "website");
    store.setCustomerSource(lost, "website");
    store.approveQuote(won);
    store.markLost(lost, "timing");
    store.markLost(nobody, null);
    const n = computeNumbers(store.state, TODAY);
    const web = n.winsBySource!.bySource.find((s) => s.source === "website")!;
    expect(web).toMatchObject({ won: 1, lost: 1, winRatePercent: 50 });
    expect(web.wonValueCents).toBe(store.state.quotes[won]!.versions[0]!.result.priceCents);
    expect(n.winsBySource!.noSource).toMatchObject({ won: 0, lost: 1, winRatePercent: 0 });
  });

  it("counts jobs that ran over by reason, with the time over, and leaves out jobs that did not", async () => {
    const store = readyStore();
    const a = await startedJob(store, "A");
    const b = await startedJob(store, "B");
    const c = await startedJob(store, "C");
    store.addTime(a.job.id, "Joinery", 6 * 3600, "2026-12-05", ""); // 120 over
    store.addTime(b.job.id, "Joinery", 5 * 3600, "2026-12-05", ""); // 60 over
    store.addTime(c.job.id, "Joinery", 3 * 3600, "2026-12-05", ""); // under
    store.finishJob(a.job.id, 185000, 0, "underestimated");
    store.finishJob(b.job.id, 185000, 0);
    store.finishJob(c.job.id, 185000, 0);
    const n = computeNumbers(store.state, TODAY);
    expect(n.overReasons).toMatchObject({ jobs: 3, ranOver: 2, minutesOver: 180 });
    expect(n.overReasons!.byReason.find((r) => r.reason === "underestimated")).toMatchObject({
      jobs: 1,
      minutesOver: 120,
    });
    expect(n.overReasons!.noReason).toMatchObject({ jobs: 1, minutesOver: 60 });
  });

  it("the made-up shop has something real to show in all three sections", async () => {
    const store = new Store(memoryLocal(), clockFrom(Date.UTC(2026, 11, 5, 12)));
    await store.loadSample();
    const n = computeNumbers(store.state, TODAY);
    expect(n.quotes!.lost).toBe(2);
    expect(n.quotes!.winRatePercent).not.toBeNull();
    expect(n.lostReasons!.byReason.find((r) => r.reason === "price")!.quotes).toBe(1);
    expect(n.lostReasons!.noReason.quotes).toBe(1);
    expect(n.overReasons!.ranOver).toBeGreaterThan(0);
    expect(n.overReasons!.noReason.jobs).toBeGreaterThan(0);
    expect(n.winsBySource!.bySource.some((s) => s.won + s.lost > 0)).toBe(true);
  });
});
