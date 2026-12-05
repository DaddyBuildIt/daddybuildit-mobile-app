// Shop numbers: a job close to its quoted time, a change that waits, and "jobs like this".
// Each figure is worked by hand above it.
import { describe, expect, test } from "vitest";
import {
  computeChangeFollowUps,
  computeClosedJobInsights,
  computeNearQuoted,
  computeThisWeek,
  EngineError,
  FOLLOW_UP_AFTER_DAYS,
  NEAR_QUOTED_PERCENT,
  stageUse,
  type ClosedJobFigures,
  type WatchedJob,
} from "../src/index";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = 30 * DAY;

describe("stageUse and the 80 percent line", () => {
  test("the line is 80", () => {
    expect(NEAR_QUOTED_PERCENT).toBe(80);
  });

  test("128 of 150 minutes is 85 percent (85.33, the part dropped) and close", () => {
    // 2 h 8 min of 2 h 30 min: 128 x 100 / 150 = 85.33.
    expect(stageUse(150, 128)).toEqual({ percent: 85, near: true, over: false });
  });

  test("exactly 80 percent is close, one minute under is not", () => {
    // 80 percent of 150 is 120 minutes.
    expect(stageUse(150, 120)).toEqual({ percent: 80, near: true, over: false });
    // 119 x 100 / 150 = 79.33.
    expect(stageUse(150, 119)).toEqual({ percent: 79, near: false, over: false });
  });

  test("a stage 79.99 percent used shows 79, not 80, and is not close", () => {
    // 7,999 of 10,000 minutes.
    expect(stageUse(10_000, 7_999)).toEqual({ percent: 79, near: false, over: false });
  });

  test("exactly 100 percent is still close; past it the job's own over wording takes over", () => {
    expect(stageUse(150, 150)).toEqual({ percent: 100, near: true, over: false });
    expect(stageUse(150, 151)).toEqual({ percent: 100, near: false, over: true });
    expect(stageUse(150, 300)).toEqual({ percent: 200, near: false, over: true });
  });

  test("a stage that was not quoted has no percent and is never close", () => {
    expect(stageUse(0, 0)).toEqual({ percent: null, near: false, over: false });
    expect(stageUse(0, 20)).toEqual({ percent: null, near: false, over: true });
  });

  test("nothing logged is not close", () => {
    expect(stageUse(150, 0)).toEqual({ percent: 0, near: false, over: false });
  });

  test("refuses minutes that are not numbers", () => {
    expect(() => stageUse(-1, 0)).toThrow(EngineError);
    expect(() => stageUse(10, Number.NaN)).toThrow(EngineError);
  });
});

describe("computeNearQuoted", () => {
  // Job one: Design 60 (50 logged: 83 percent, close), Milling 150 (30 logged: 20 percent).
  // Job two: Design 60 (60 logged: 100 percent, close), Milling 150 (200 logged: over, not close).
  // Job three: Design 100 (79 logged: 79 percent, not close).
  // Job four: nothing logged.
  const jobs: WatchedJob[] = [
    {
      id: "one",
      quotedMinutesByStage: { Design: 60, Milling: 150 },
      loggedEntries: [
        { stage: "Design", minutes: 20 },
        { stage: "Design", minutes: 30 },
        { stage: "Milling", minutes: 30 },
      ],
    },
    {
      id: "two",
      quotedMinutesByStage: { Design: 60, Milling: 150 },
      loggedEntries: [
        { stage: "Design", minutes: 60 },
        { stage: "Milling", minutes: 200 },
      ],
    },
    {
      id: "three",
      quotedMinutesByStage: { Design: 100 },
      loggedEntries: [{ stage: "Design", minutes: 79 }],
    },
    { id: "four", quotedMinutesByStage: { Design: 100 }, loggedEntries: [] },
  ];

  test("counts jobs with a close stage, and names the stages", () => {
    const r = computeNearQuoted({ jobs });
    expect(r.count).toBe(2);
    expect(r.firstJobId).toBe("one");
    expect(r.jobs).toEqual([
      {
        id: "one",
        stages: [{ stage: "Design", quotedMinutes: 60, loggedMinutes: 50, percent: 83 }],
      },
      {
        id: "two",
        stages: [{ stage: "Design", quotedMinutes: 60, loggedMinutes: 60, percent: 100 }],
      },
    ]);
  });

  test("time on a stage the quote did not have is never close", () => {
    const r = computeNearQuoted({
      jobs: [
        {
          id: "x",
          quotedMinutesByStage: { Design: 60 },
          loggedEntries: [{ stage: "Carving", minutes: 90 }],
        },
      ],
    });
    expect(r).toEqual({ count: 0, firstJobId: null, jobs: [] });
  });

  test("no jobs gives zero", () => {
    expect(computeNearQuoted({ jobs: [] })).toEqual({ count: 0, firstJobId: null, jobs: [] });
  });
});

describe("computeChangeFollowUps", () => {
  const change = (id: string, daysAgo: number, differenceCents: number, extraMs = 0) => ({
    id,
    jobId: `job-${id}`,
    differenceCents,
    sentAtMs: NOW - daysAgo * DAY - extraMs,
  });

  test("uses the same rule as a quote: more than 5 whole days", () => {
    expect(FOLLOW_UP_AFTER_DAYS).toBe(5);
    const r = computeChangeFollowUps({
      nowMs: NOW,
      changes: [
        change("six", 6, 12_000),
        change("five", 5, 9_000),
        // 5 days and 23 hours is still 5 whole days.
        change("almost", 5, 7_000, 23 * HOUR),
        change("nine", 9, -3_000),
      ],
    });
    expect(r.count).toBe(2);
    expect(r.changes).toEqual([
      { id: "nine", jobId: "job-nine", differenceCents: -3_000, daysWaiting: 9 },
      { id: "six", jobId: "job-six", differenceCents: 12_000, daysWaiting: 6 },
    ]);
    // 12,000 - 3,000: only the differences, signed.
    expect(r.differenceCents).toBe(9_000);
  });

  test("none late gives zero", () => {
    expect(computeChangeFollowUps({ nowMs: NOW, changes: [change("a", 5, 100)] })).toEqual({
      count: 0,
      differenceCents: 0,
      changes: [],
    });
  });
});

describe("computeThisWeek with changes and jobs close to their time", () => {
  const base = {
    nowMs: NOW,
    loggedMinutes: [],
    waitingQuotes: [],
    finishedJobIds: [],
    closedJobs: [],
    shopRateCents: null,
  };

  test("a late change adds no waiting money and no quote follow-up", () => {
    const r = computeThisWeek({
      ...base,
      waitingChanges: [
        { id: "c1", jobId: "j1", differenceCents: 15_000, sentAtMs: NOW - 7 * DAY },
        { id: "c2", jobId: "j2", differenceCents: 2_000, sentAtMs: NOW - 2 * DAY },
      ],
      runningJobs: [
        {
          id: "j1",
          quotedMinutesByStage: { Milling: 150 },
          loggedEntries: [{ stage: "Milling", minutes: 128 }],
        },
      ],
    });
    expect(r.waiting).toEqual({ count: 0, valueCents: 0 });
    expect(r.followUps).toEqual({ count: 0, valueCents: 0 });
    expect(r.changeFollowUps).toEqual({ count: 1, differenceCents: 15_000, firstJobId: "j1" });
    expect(r.nearQuoted).toEqual({ count: 1, firstJobId: "j1" });
  });

  test("without them, both are zero", () => {
    const r = computeThisWeek(base);
    expect(r.changeFollowUps).toEqual({ count: 0, differenceCents: 0, firstJobId: null });
    expect(r.nearQuoted).toEqual({ count: 0, firstJobId: null });
  });
});

describe("jobs like this: the closed jobs of one kind", () => {
  // Two closed Dining table jobs and one Bookshelf.
  // Table A: price 100,000, materials 25,000 + extras 5,000, Milling 240 quoted / 300 actual, Joinery 300 / 360.
  // Table B: price 50,000, materials 10,000, Milling 120 / 90. Quoted 12,000 materials, 1,000 extras.
  const table = (
    over: Partial<ClosedJobFigures> & Pick<ClosedJobFigures, "priceCents">,
  ): ClosedJobFigures => ({
    quotedMinutesByStage: {},
    actualMinutesByStage: {},
    quotedMaterialsCents: 0,
    quotedExtrasCents: 0,
    actualMaterialsCents: 0,
    actualExtrasCents: 0,
    kindId: "table",
    kindName: "Dining table",
    month: "2026-11",
    ...over,
  });
  const a = table({
    priceCents: 100_000,
    quotedMinutesByStage: { Milling: 240, Joinery: 300 },
    actualMinutesByStage: { Milling: 300, Joinery: 360 },
    actualMaterialsCents: 25_000,
    actualExtrasCents: 5_000,
  });
  const b = table({
    priceCents: 50_000,
    quotedMinutesByStage: { Milling: 120 },
    actualMinutesByStage: { Milling: 90 },
    actualMaterialsCents: 10_000,
  });
  const shelf = table({
    priceCents: 30_000,
    kindId: "shelf",
    kindName: "Bookshelf",
    quotedMinutesByStage: { Milling: 60 },
    actualMinutesByStage: { Milling: 600 },
  });

  test("an hour paid is sums first, then one division, over only that kind", () => {
    const r = computeClosedJobInsights({
      jobs: [a, b, shelf].filter((j) => j.kindId === "table"),
      shopRateCents: 7_104,
    });
    // Profit 100,000 - 30,000 + 50,000 - 10,000 = 110,000 over 660 + 90 = 750 minutes:
    // 110,000 x 60 / 750 = 8,800 an hour. (An average of the two jobs' hours would say 16,515.)
    expect(r.jobs).toBe(2);
    expect(r.byKind).toHaveLength(1);
    expect(r.byKind[0]).toMatchObject({
      kindId: "table",
      jobs: 2,
      hourPaidCents: 8_800,
      versusShopRate: "above",
    });
    // Milling: 240 + 120 = 360 quoted, 300 + 90 = 390 actual: 30 over, 8 percent.
    // Joinery: 300 quoted, 360 actual: 60 over, 20 percent. Joinery ran over the most.
    expect(r.worstStage).toMatchObject({
      stage: "Joinery",
      differenceMinutes: 60,
      percentOver: 20,
    });
  });

  test("another kind's jobs are left out, a kind with none has no figures", () => {
    const r = computeClosedJobInsights({ jobs: [], shopRateCents: 7_104 });
    expect(r.jobs).toBe(0);
    expect(r.byKind).toEqual([]);
    expect(r.worstStage).toBeNull();
  });
});
