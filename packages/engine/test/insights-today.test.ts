// Shop numbers: the week on Today, follow-ups and a customer's history. Each figure is worked by hand above it.
import { describe, expect, test } from "vitest";
import {
  computeCustomerHistory,
  computeFollowUps,
  computeThisWeek,
  EngineError,
  FOLLOW_UP_AFTER_DAYS,
  type ClosedJobFigures,
} from "../src/index";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = 30 * DAY;

// Same two jobs as the closed-job examples: A pays 6,364 an hour, B 26,667, together 8,800.
const jobA: ClosedJobFigures = {
  priceCents: 100_000,
  quotedMinutesByStage: { Milling: 240, Joinery: 300 },
  actualMinutesByStage: { Milling: 300, Joinery: 360 },
  quotedMaterialsCents: 20_000,
  quotedExtrasCents: 0,
  actualMaterialsCents: 25_000,
  actualExtrasCents: 5_000,
  kindId: "table",
  kindName: "Dining table",
  month: "2026-10",
};
const jobB: ClosedJobFigures = {
  priceCents: 50_000,
  quotedMinutesByStage: { Milling: 120 },
  actualMinutesByStage: { Milling: 90 },
  quotedMaterialsCents: 12_000,
  quotedExtrasCents: 1_000,
  actualMaterialsCents: 10_000,
  actualExtrasCents: 0,
  kindId: "shelf",
  kindName: "Bookshelf",
  month: "2026-11",
};

describe("quotes to follow up", () => {
  // Now is day 30. Waited: q1 10 days 3 hours (10 whole days), q2 exactly 6 days,
  // q3 5 days 23 hours (5 whole days), q4 exactly 5 days, q5 2 days.
  // More than 5 whole days: q1 and q2, oldest first. Value 10,000 + 25,050 = 35,050.
  const quotes = [
    { id: "q2", priceCents: 25_050, sentAtMs: NOW - 6 * DAY },
    { id: "q3", priceCents: 7_000, sentAtMs: NOW - 5 * DAY - 23 * HOUR },
    { id: "q1", priceCents: 10_000, sentAtMs: NOW - 10 * DAY - 3 * HOUR },
    { id: "q4", priceCents: 8_000, sentAtMs: NOW - 5 * DAY },
    { id: "q5", priceCents: 9_000, sentAtMs: NOW - 2 * DAY },
  ];
  test("lists those waiting more than 5 whole days, oldest first", () => {
    expect(FOLLOW_UP_AFTER_DAYS).toBe(5);
    expect(computeFollowUps({ quotes, nowMs: NOW })).toEqual({
      count: 2,
      valueCents: 35_050,
      quotes: [
        {
          id: "q1",
          priceCents: 10_000,
          daysWaiting: 10,
          opened: false,
          timesOpened: 0,
          daysSinceOpened: null,
        },
        {
          id: "q2",
          priceCents: 25_050,
          daysWaiting: 6,
          opened: false,
          timesOpened: 0,
          daysSinceOpened: null,
        },
      ],
    });
  });
  test("a quote sent in the future or none at all gives an empty list", () => {
    expect(computeFollowUps({ quotes: [], nowMs: NOW })).toEqual({
      count: 0,
      valueCents: 0,
      quotes: [],
    });
    expect(
      computeFollowUps({ quotes: [{ id: "x", priceCents: 1, sentAtMs: NOW + DAY }], nowMs: NOW })
        .count,
    ).toBe(0);
  });
  test("same time sent falls back to the id", () => {
    const r = computeFollowUps({
      quotes: [
        { id: "b", priceCents: 1, sentAtMs: 0 },
        { id: "a", priceCents: 1, sentAtMs: 0 },
      ],
      nowMs: NOW,
    });
    expect(r.quotes.map((q) => q.id)).toEqual(["a", "b"]);
  });
  test("refuses a price that is not whole cents", () => {
    expect(() =>
      computeFollowUps({ quotes: [{ id: "x", priceCents: 1.5, sentAtMs: 0 }], nowMs: NOW }),
    ).toThrow(EngineError);
  });
});

describe("the week on Today", () => {
  // 90 + 45 + 125 = 260 minutes = 4.33 hours. Waiting 10,000 + 25,050 + 7,000 = 42,050 (3 quotes),
  // of which q1 and q2 are more than 5 days old: 35,050. Closed jobs together pay 8,800 an hour
  // against a rate of 7,000: above.
  const base = {
    nowMs: NOW,
    loggedMinutes: [90, 45, 125],
    waitingQuotes: [
      { id: "q1", priceCents: 10_000, sentAtMs: NOW - 10 * DAY },
      { id: "q2", priceCents: 25_050, sentAtMs: NOW - 6 * DAY },
      { id: "q3", priceCents: 7_000, sentAtMs: NOW - 1 * DAY },
    ],
    finishedJobIds: ["j2", "j1"],
    closedJobs: [jobA, jobB],
    shopRateCents: 7_000,
  };
  test("works each figure", () => {
    expect(computeThisWeek(base)).toEqual({
      minutesLogged: 260,
      hoursLogged: 4.33,
      waiting: { count: 3, valueCents: 42_050 },
      followUps: { count: 2, valueCents: 35_050 },
      finished: { count: 2, firstJobId: "j2" },
      nearQuoted: { count: 0, firstJobId: null },
      changeFollowUps: { count: 0, differenceCents: 0, firstJobId: null },
      hourPaid: { jobs: 2, hourPaidCents: 8_800, versusShopRate: "above", shopRateCents: 7_000 },
    });
  });
  test("a shop with nothing yet is all zeros and no hour figure", () => {
    expect(
      computeThisWeek({
        nowMs: NOW,
        loggedMinutes: [],
        waitingQuotes: [],
        finishedJobIds: [],
        closedJobs: [],
        shopRateCents: null,
      }),
    ).toEqual({
      minutesLogged: 0,
      hoursLogged: 0,
      waiting: { count: 0, valueCents: 0 },
      followUps: { count: 0, valueCents: 0 },
      finished: { count: 0, firstJobId: null },
      nearQuoted: { count: 0, firstJobId: null },
      changeFollowUps: { count: 0, differenceCents: 0, firstJobId: null },
      hourPaid: null,
    });
  });
  test("an hour figure is below a higher rate, and null with no rate", () => {
    expect(computeThisWeek({ ...base, shopRateCents: 9_000 }).hourPaid?.versusShopRate).toBe(
      "below",
    );
    const none = computeThisWeek({ ...base, shopRateCents: null }).hourPaid;
    expect(none?.versusShopRate).toBeNull();
    expect(none?.hourPaidCents).toBe(8_800);
  });
  test("closed jobs with no time logged have jobs but no hour figure", () => {
    const untimed = { ...jobB, actualMinutesByStage: {} };
    expect(computeThisWeek({ ...base, closedJobs: [untimed] }).hourPaid).toEqual({
      jobs: 1,
      hourPaidCents: null,
      versusShopRate: null,
      shopRateCents: 7_000,
    });
  });
  test("refuses minutes that are not whole", () => {
    expect(() => computeThisWeek({ ...base, loggedMinutes: [1.5] })).toThrow(EngineError);
  });
});

describe("a customer's history", () => {
  // Quotes: approved 100,000 and 50,000 (won 2), declined and expired (lost 2), one sent (waiting 1), one cancelled.
  // Jobs: A and B. Billed 150,000. Hours 750 minutes = 12.5. An hour paid 8,800 (sums first, not 16,515.5).
  const history = computeCustomerHistory({
    quotes: [
      { id: "a", title: "Table", status: "approved", priceCents: 100_000, sentAtMs: 1_000 },
      { id: "b", title: "Shelf", status: "approved", priceCents: 50_000, sentAtMs: 3_000 },
      { id: "c", title: "Desk", status: "declined", priceCents: 70_000, sentAtMs: 2_000 },
      { id: "d", title: "Chair", status: "expired", priceCents: 30_000, sentAtMs: 500 },
      { id: "e", title: "Bench", status: "sent", priceCents: 40_000, sentAtMs: 4_000 },
      { id: "f", title: "Stool", status: "cancelled", priceCents: 10_000, sentAtMs: 600 },
    ],
    jobs: [
      { id: "ja", title: "Table", closedAtMs: 5_000, figures: jobA },
      { id: "jb", title: "Shelf", closedAtMs: 9_000, figures: jobB },
    ],
    shopRateCents: 7_000,
  });
  test("counts how their quotes ended, newest first", () => {
    expect([history.won, history.lost, history.waiting, history.cancelled]).toEqual([2, 2, 1, 1]);
    expect(history.quotes.map((q) => [q.id, q.outcome])).toEqual([
      ["e", "waiting"],
      ["b", "won"],
      ["c", "lost"],
      ["a", "won"],
      ["f", "cancelled"],
      ["d", "lost"],
    ]);
  });
  test("adds up what was billed and works what an hour paid from sums", () => {
    expect(history.totalBilledCents).toBe(150_000);
    expect(history.totalHours).toBe(12.5);
    expect(history.hourPaidCents).toBe(8_800);
    expect(history.versusShopRate).toBe("above");
  });
  test("each job has its own bill and hour figure, newest first", () => {
    expect(history.jobs).toEqual([
      { id: "jb", title: "Shelf", closedAtMs: 9_000, billedCents: 50_000, hourPaidCents: 26_667 },
      { id: "ja", title: "Table", closedAtMs: 5_000, billedCents: 100_000, hourPaidCents: 6_364 },
    ]);
  });
  test("a customer with nothing is empty, not an error", () => {
    expect(computeCustomerHistory({ quotes: [], jobs: [], shopRateCents: null })).toEqual({
      quotes: [],
      won: 0,
      lost: 0,
      waiting: 0,
      cancelled: 0,
      jobs: [],
      totalBilledCents: 0,
      totalHours: 0,
      hourPaidCents: null,
      versusShopRate: null,
    });
  });
  test("refuses a draft", () => {
    expect(() =>
      computeCustomerHistory({
        quotes: [{ id: "x", title: "T", status: "draft" as never, priceCents: 1, sentAtMs: 0 }],
        jobs: [],
        shopRateCents: null,
      }),
    ).toThrow(EngineError);
  });
});
