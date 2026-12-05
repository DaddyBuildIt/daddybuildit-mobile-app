import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeJobCloseout } from "../../src/calc";
import { computeNumbers, weeklyMinutes } from "../../src/numbers";
import { PENDING_KEY, STATE_KEY, Store, memoryLocal } from "../../src/store";

/**
 * The two fixtures are the raw text the version before "Your numbers" saved on a
 * phone (the made-up shop, and a small shop built by hand). They are never
 * rewritten by a test.
 */
const fixture = (name: string) =>
  readFileSync(join(__dirname, "fixtures", `state-v1-${name}.json`), "utf8");

const TODAY = new Date(2026, 11, 5, 12);

function open(name: string) {
  const raw = fixture(name);
  const local = memoryLocal();
  local.set(STATE_KEY, raw);
  const store = new Store(local);
  return { raw, local, store };
}

describe("data saved by the version before Your numbers", () => {
  for (const name of ["sample", "real"]) {
    it(`loads the ${name} shop unchanged and reading the numbers writes nothing`, () => {
      const { raw, local, store } = open(name);
      expect(store.state).toEqual(JSON.parse(raw));
      expect(store.hasData).toBe(true);
      const before = JSON.stringify(store.state);
      const numbers = computeNumbers(store.state, TODAY);
      expect(numbers.closedJobs).not.toBeNull();
      expect(numbers.quotes).not.toBeNull();
      expect(numbers.workBooked).not.toBeNull();
      expect(numbers.rateCheck).not.toBeNull();
      expect(JSON.stringify(store.state)).toBe(before);
      expect(store.state).toEqual(JSON.parse(raw));
      expect(local.get(STATE_KEY)).toBe(raw);
      expect(local.get(PENDING_KEY)).toBeNull();
    });
  }
});

describe("the numbers for a small shop", () => {
  const { store } = open("real");
  const n = computeNumbers(store.state, TODAY);

  it("works what an hour paid with the engine, agreeing with the finish screen to the cent", () => {
    const job = Object.values(store.state.jobs).find((j) => j.status === "closed")!;
    const c = job.closeout!;
    const screen = computeJobCloseout(job, c.priceCents, c.feePercent, c.rate);
    expect(n.closedJobs!.jobs).toBe(1);
    expect(n.closedJobs!.hourPaidCents).toBe(screen.closeout.profitPerHourCents);
    expect(n.closedJobs!.hourPaidCents).not.toBeNull();
    expect(n.closedJobs!.byKind.map((k) => k.kindName)).toEqual(["Dining table"]);
    expect(n.shopRateCents).toBe(store.rateCents());
    expect(n.closedJobs!.byKind[0]!.versusShopRate).toBe(
      n.closedJobs!.hourPaidCents! < n.shopRateCents! ? "below" : "above",
    );
  });

  it("names the stage that ran over the most", () => {
    expect(n.closedJobs!.worstStage).toMatchObject({ stage: "Joinery", differenceMinutes: 180 });
    expect(n.closedJobs!.hoursVsQuotedPercent).toBe(50);
  });

  it("counts approved quotes and quotes still waiting, and none lost", () => {
    expect(n.quotes).toMatchObject({ won: 3, waiting: 1, lost: 0 });
    expect(n.quotes!.waitingValueCents).toBeGreaterThan(0);
  });

  it("counts the work booked at the recent pace", () => {
    // Open job: 300 quoted, 120 logged. Approved quote with no job: 180.
    expect(n.workBooked).toMatchObject({ bookedMinutes: 360, bookedHours: 6 });
    // 120 minutes in the last 4 weeks plus 720 three weeks back: 3.5 hours a week.
    expect(n.workBooked!.paceHoursPerWeek).toBe(3.5);
    expect(n.workBooked!.weeksBooked).toBe(1.7);
    expect(n.workBooked!.moneyToComeCents).toBeGreaterThan(0);
  });

  it("says the shop rate check is not ready until 4 weeks have time", () => {
    expect(n.rateCheck).toMatchObject({ state: "not_enough", weeksWithTime: 2, weeksNeeded: 4 });
  });
});

describe("the made-up shop", () => {
  const { store } = open("sample");
  const n = computeNumbers(store.state, TODAY);

  it("has four finished dining tables, and an open job and a waiting quote", () => {
    expect(n.closedJobs!.jobs).toBe(4);
    expect(n.closedJobs!.byKind).toHaveLength(1);
    expect(n.closedJobs!.byStage.length).toBe(5);
    expect(n.closedJobs!.worstStage?.stage).toBe("Joinery");
    expect(n.quotes!.waiting).toBe(1);
    expect(n.quotes!.won).toBe(1);
    expect(n.workBooked!.bookedMinutes).toBeGreaterThan(0);
  });
});

describe("an empty shop and odd records", () => {
  it("gives empty numbers, and no rate when the rate is not set", () => {
    const store = new Store(memoryLocal());
    store.beginShop();
    const n = computeNumbers(store.state, TODAY);
    expect(n.closedJobs!.jobs).toBe(0);
    expect(n.quotes).toMatchObject({ won: 0, waiting: 0 });
    expect(n.workBooked!.bookedMinutes).toBe(0);
    expect(n.rateCheck).toEqual({ state: "no_rate" });
    expect(n.shopRateCents).toBeNull();
  });

  it("puts a day of logged time in the right week, and leaves out future days", () => {
    const { store } = open("real");
    const jobs = Object.values(store.state.jobs);
    const job = jobs.find((j) => j.status === "open")!;
    job.entries = [
      {
        id: "a",
        stage: "Joinery",
        seconds: 600,
        date: "2026-12-05",
        note: "",
        source: "hand",
        at: "",
      },
      {
        id: "b",
        stage: "Joinery",
        seconds: 600,
        date: "2026-11-28",
        note: "",
        source: "hand",
        at: "",
      },
      {
        id: "c",
        stage: "Joinery",
        seconds: 600,
        date: "2026-11-20",
        note: "",
        source: "hand",
        at: "",
      },
      {
        id: "d",
        stage: "Joinery",
        seconds: 600,
        date: "2026-12-06",
        note: "",
        source: "hand",
        at: "",
      },
      {
        id: "e",
        stage: "Joinery",
        seconds: 600,
        date: "2026-01-01",
        note: "",
        source: "hand",
        at: "",
      },
    ];
    const weeks = weeklyMinutes([job], TODAY, 4);
    expect(weeks).toEqual([10, 10, 10, 0]);
  });
});
