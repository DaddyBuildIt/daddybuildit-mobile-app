// Shop numbers: worked examples. Each figure is worked out by hand in the comment above it.
import { describe, expect, test } from "vitest";
import {
  computeClosedJobInsights,
  computeCloseout,
  computeQuoteOutcomes,
  computeShopRateCheck,
  computeWorkBooked,
  EngineError,
  scaleBars,
  type ClosedJobFigures,
  type QuoteFigures,
  type ShopRateInput,
} from "../src/index";

const DAY = 86_400_000;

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
const { month: _m, kindId: _k, kindName: _n, ...closeoutPartsA } = jobA;
void _m;
void _k;
void _n;

describe("closed jobs", () => {
  // A: cost 25,000 + 5,000 = 30,000, profit 70,000, 660 minutes: 70,000 x 60 / 660 = 6,363.6 -> 6,364.
  // B: profit 50,000 - 10,000 = 40,000, 90 minutes: 40,000 x 60 / 90 = 26,666.7 -> 26,667.
  // Together: price 150,000, cost 40,000, profit 110,000, 750 minutes (12.5 hours):
  //   110,000 x 60 / 750 = 8,800. The average of the two (16,515.5) would be wrong.
  // Quoted minutes: 540 + 120 = 660. Actual 750. 90 / 660 = 13.6% -> 14% over.
  const result = computeClosedJobInsights({ jobs: [jobA, jobB], shopRateCents: 7_000 });

  test("totals are sums, then one division", () => {
    expect(result.jobs).toBe(2);
    expect(result.jobsWithTime).toBe(2);
    expect(result.totalPriceCents).toBe(150_000);
    expect(result.totalCostCents).toBe(40_000);
    expect(result.totalHours).toBe(12.5);
    expect(result.hourPaidCents).toBe(8_800);
    expect(result.hoursVsQuotedPercent).toBe(14);
    expect(result.materialsGapCents).toBe(35_000 - 32_000);
    expect(result.extrasGapCents).toBe(5_000 - 1_000);
  });

  test("one job agrees with its close-out to the cent", () => {
    const one = computeClosedJobInsights({ jobs: [jobA], shopRateCents: null });
    const c = computeCloseout(closeoutPartsA);
    expect(c.profitPerHourCents).toBe(6_364);
    expect(one.hourPaidCents).toBe(c.profitPerHourCents);
    expect(one.totalHours).toBe(c.actualHours);
  });

  test("kinds are ranked and marked against the shop rate", () => {
    expect(result.byKind.map((k) => [k.kindName, k.hourPaidCents, k.versusShopRate])).toEqual([
      ["Bookshelf", 26_667, "above"],
      ["Dining table", 6_364, "below"],
    ]);
  });

  test("no shop rate means no mark", () => {
    const r = computeClosedJobInsights({ jobs: [jobA], shopRateCents: null });
    expect(r.byKind[0]!.versusShopRate).toBeNull();
  });

  // Milling: quoted 240 + 120 = 360, actual 300 + 90 = 390, +30 (8.3% -> 8%).
  // Joinery: quoted 300, actual 360, +60 (20%). Joinery loses the most.
  test("stages and the worst stage", () => {
    expect(result.byStage).toEqual([
      {
        stage: "Milling",
        jobs: 2,
        quotedMinutes: 360,
        actualMinutes: 390,
        differenceMinutes: 30,
        percentOver: 8,
      },
      {
        stage: "Joinery",
        jobs: 1,
        quotedMinutes: 300,
        actualMinutes: 360,
        differenceMinutes: 60,
        percentOver: 20,
      },
    ]);
    expect(result.worstStage?.stage).toBe("Joinery");
  });

  test("months run oldest first", () => {
    expect(result.byMonth.map((m) => [m.month, m.jobs, m.hourPaidCents])).toEqual([
      ["2026-10", 1, 6_364],
      ["2026-11", 1, 26_667],
    ]);
  });

  test("a job with no time logged counts in money but not in the hour figure", () => {
    const idle: ClosedJobFigures = {
      ...jobB,
      actualMinutesByStage: {},
      kindId: null,
      kindName: null,
    };
    const r = computeClosedJobInsights({ jobs: [jobA, idle], shopRateCents: null });
    expect(r.jobs).toBe(2);
    expect(r.jobsWithTime).toBe(1);
    expect(r.totalPriceCents).toBe(150_000);
    expect(r.hourPaidCents).toBe(6_364);
    expect(r.byStage.map((s) => s.stage)).toEqual(["Milling", "Joinery"]);
    const none = r.byKind.find((k) => k.kindId === null)!;
    expect(none.hourPaidCents).toBeNull();
    expect(r.byKind.at(-1)).toBe(none);
  });

  test("a job that lost money gives a negative hour", () => {
    const loss = { ...jobA, priceCents: 10_000 };
    // (10,000 - 30,000) x 60 / 660 = -1,818.18 -> -1,818
    expect(computeClosedJobInsights({ jobs: [loss], shopRateCents: 100 }).hourPaidCents).toBe(
      -1_818,
    );
  });

  test("nothing closed gives calm empty answers", () => {
    const r = computeClosedJobInsights({ jobs: [], shopRateCents: 5_000 });
    expect(r).toMatchObject({
      jobs: 0,
      totalHours: 0,
      hourPaidCents: null,
      hoursVsQuotedPercent: null,
      byKind: [],
      byStage: [],
      worstStage: null,
      byMonth: [],
    });
  });

  test("nothing over means no worst stage", () => {
    const under = { ...jobA, actualMinutesByStage: { Milling: 100, Joinery: 100 } };
    expect(computeClosedJobInsights({ jobs: [under], shopRateCents: null }).worstStage).toBeNull();
  });

  test("a bad month or a fraction of a cent is refused", () => {
    expect(() =>
      computeClosedJobInsights({ jobs: [{ ...jobA, month: "Oct" }], shopRateCents: null }),
    ).toThrow(EngineError);
    expect(() =>
      computeClosedJobInsights({ jobs: [{ ...jobA, priceCents: 1.5 }], shopRateCents: null }),
    ).toThrow(EngineError);
  });
});

const q = (status: QuoteFigures["status"], extra: Partial<QuoteFigures> = {}): QuoteFigures => ({
  status,
  kindId: "table",
  kindName: "Dining table",
  priceCents: 10_000,
  firstSentAtMs: 0,
  approvedAtMs: null,
  ...extra,
});

describe("how quotes end", () => {
  // Won: 3 (priced 100,000, 50,000, 20,000), lost: declined + expired = 2, waiting 1 at 30,000, cancelled 1.
  // Win rate 3 / 5 = 60%. Days to yes 2, 5, 4: the middle is 4.
  const quotes: QuoteFigures[] = [
    q("approved", { priceCents: 100_000, approvedAtMs: 2 * DAY }),
    q("approved", { priceCents: 50_000, approvedAtMs: 5 * DAY }),
    q("approved", {
      priceCents: 20_000,
      approvedAtMs: 4 * DAY,
      kindId: "shelf",
      kindName: "Bookshelf",
    }),
    q("declined"),
    q("expired", { kindId: "shelf", kindName: "Bookshelf" }),
    q("sent", { priceCents: 30_000 }),
    q("cancelled"),
  ];
  const r = computeQuoteOutcomes({ quotes });

  test("counts, rate, days and money", () => {
    expect(r).toMatchObject({
      waiting: 1,
      won: 3,
      lost: 2,
      cancelled: 1,
      waitingValueCents: 30_000,
      wonValueCents: 170_000,
      winRatePercent: 60,
      medianDaysToYes: 4,
    });
  });

  // Dining table: won 2 (2 and 5 days: 3.5 days -> 4), lost 1 (declined), waiting 1, cancelled 1: 2 / 3 = 67%.
  // Bookshelf: won 1 (4 days), lost 1: 50%.
  test("by kind of work", () => {
    const t = r.byKind.find((k) => k.kindId === "table")!;
    const s = r.byKind.find((k) => k.kindId === "shelf")!;
    expect([t.won, t.lost, t.waiting, t.cancelled, t.winRatePercent, t.medianDaysToYes]).toEqual([
      2, 1, 1, 1, 67, 4,
    ]);
    expect([s.won, s.lost, s.winRatePercent, s.medianDaysToYes]).toEqual([1, 1, 50, 4]);
  });

  test("no rate when nothing is won or lost, no days without both times", () => {
    const only = computeQuoteOutcomes({ quotes: [q("sent"), q("approved")] });
    expect(only.winRatePercent).toBe(100);
    expect(only.medianDaysToYes).toBeNull();
    const waiting = computeQuoteOutcomes({ quotes: [q("sent")] });
    expect(waiting.winRatePercent).toBeNull();
    const empty = computeQuoteOutcomes({ quotes: [] });
    expect(empty).toMatchObject({ waiting: 0, won: 0, lost: 0, winRatePercent: null, byKind: [] });
  });

  test("a yes the same day is 0 days, and a yes before the send is held at 0", () => {
    const same = computeQuoteOutcomes({ quotes: [q("approved", { approvedAtMs: 3_600_000 })] });
    expect(same.medianDaysToYes).toBe(0);
    const odd = computeQuoteOutcomes({
      quotes: [q("approved", { firstSentAtMs: DAY, approvedAtMs: 0 })],
    });
    expect(odd.medianDaysToYes).toBe(0);
  });

  test("a draft is not a state a sent quote can have", () => {
    expect(() => computeQuoteOutcomes({ quotes: [q("draft" as "sent")] })).toThrow(EngineError);
  });
});

describe("work booked", () => {
  // Job 1: 600 quoted, 200 logged: 400 left. Job 2: 120 quoted, 180 logged: 0 left (never below zero).
  // Approved with no job: 300. Booked 700 minutes = 11.67 hours.
  // Recent weeks 120 + 240 + 0 + 360 = 720 minutes over 4 weeks = 180 a week = 3 hours a week.
  // 700 / 180 = 3.89 -> 3.9 weeks.
  // Money: 100,000 - 30,000 = 70,000 and 20,000 - 0 = 20,000: 90,000.
  const input = {
    jobs: [
      { quotedMinutes: 600, loggedMinutes: 200, priceCents: 100_000, depositReceivedCents: 30_000 },
      { quotedMinutes: 120, loggedMinutes: 180, priceCents: 20_000, depositReceivedCents: 0 },
    ],
    approvedQuotesMinutes: [300],
    recentWeeklyMinutes: [120, 240, 0, 360],
  };
  test("worked example", () => {
    expect(computeWorkBooked(input)).toEqual({
      bookedMinutes: 700,
      bookedHours: 11.67,
      paceHoursPerWeek: 3,
      weeksBooked: 3.9,
      moneyToComeCents: 90_000,
      finishedJobs: 0,
      finishedMoneyToComeCents: 0,
    });
  });
  test("no pace means no weeks", () => {
    const r = computeWorkBooked({ ...input, recentWeeklyMinutes: [0, 0, 0, 0] });
    expect(r.weeksBooked).toBeNull();
    expect(r.paceHoursPerWeek).toBe(0);
    expect(r.bookedMinutes).toBe(700);
  });
  test("a deposit above the price does not take money away", () => {
    const r = computeWorkBooked({
      ...input,
      jobs: [
        { quotedMinutes: 0, loggedMinutes: 0, priceCents: 1_000, depositReceivedCents: 5_000 },
      ],
    });
    expect(r.moneyToComeCents).toBe(0);
  });
  test("nothing booked", () => {
    expect(
      computeWorkBooked({ jobs: [], approvedQuotesMinutes: [], recentWeeklyMinutes: [] }),
    ).toEqual({
      bookedMinutes: 0,
      bookedHours: 0,
      paceHoursPerWeek: 0,
      weeksBooked: null,
      moneyToComeCents: 0,
      finishedJobs: 0,
      finishedMoneyToComeCents: 0,
    });
  });
  // Finished jobs: 61,520 less a deposit of 30,760 is 30,760; 20,000 with no deposit is 20,000;
  // a deposit above the price (1,000 of 500) takes nothing away. 30,760 + 20,000 + 0 = 50,760.
  test("jobs done but not closed out are their own line and add no booked time", () => {
    const r = computeWorkBooked({
      ...input,
      finishedJobs: [
        { quotedMinutes: 210, loggedMinutes: 0, priceCents: 61_520, depositReceivedCents: 30_760 },
        { quotedMinutes: 60, loggedMinutes: 10, priceCents: 20_000, depositReceivedCents: 0 },
        { quotedMinutes: 0, loggedMinutes: 0, priceCents: 500, depositReceivedCents: 1_000 },
      ],
    });
    expect(r.finishedJobs).toBe(3);
    expect(r.finishedMoneyToComeCents).toBe(50_760);
    // The open-job figures do not change.
    expect(r.moneyToComeCents).toBe(90_000);
    expect(r.bookedMinutes).toBe(700);
  });
});

describe("shop rate check", () => {
  // Overhead 110,000 x 12 = 1,320,000 a year, pay 5,500,000: 6,820,000.
  // 48 weeks x 40 hours x 50% = 960 hours: 6,820,000 / 960 = 7,104.17 -> 7,104. Assumed paid hours: 20 a week.
  const shopRate: ShopRateInput = {
    overheadLines: [{ id: "o", name: "Overhead", monthlyCents: 110_000 }],
    payWantedYearCents: 5_500_000,
    weeksPerYear: 48,
    hoursPerWeek: 40,
    billablePercent: 50,
  };
  test("not enough weeks", () => {
    const r = computeShopRateCheck({ shopRate, weeklyMinutes: [600, 600, 600, 0, 0, 0, 0, 0] });
    expect(r).toEqual({
      state: "not_enough",
      weeksWithTime: 3,
      weeksNeeded: 4,
      assumedPaidHoursPerWeek: 20,
    });
  });
  // Logged: 4 x 600 = 2,400 minutes over 8 weeks = 300 a week = 5 hours. 5 / 40 = 12.5%.
  // 48 x 40 x 12.5% = 240 hours: 6,820,000 / 240 = 28,416.67 -> 28,417.
  test("worked example", () => {
    const r = computeShopRateCheck({ shopRate, weeklyMinutes: [600, 600, 600, 600, 0, 0, 0, 0] });
    expect(r).toMatchObject({
      state: "ok",
      assumedPaidHoursPerWeek: 20,
      loggedPaidHoursPerWeek: 5,
      billablePercentAtLoggedHours: 12.5,
      currentRateCents: 7_104,
      rateAtLoggedHoursCents: 28_417,
      differenceCents: 28_417 - 7_104,
    });
  });
  // 50 hours a week logged is more than 40: the share is held at 100%, 1,920 hours: 6,820,000 / 1,920 = 3,552.08 -> 3,552.
  test("the share is capped at 100", () => {
    const r = computeShopRateCheck({ shopRate, weeklyMinutes: Array(8).fill(3_000) as number[] });
    expect(r).toMatchObject({ billablePercentAtLoggedHours: 100, rateAtLoggedHoursCents: 3_552 });
  });
  test("a bad shop rate is the engine's own error", () => {
    expect(() =>
      computeShopRateCheck({ shopRate: { ...shopRate, hoursPerWeek: 0 }, weeklyMinutes: [] }),
    ).toThrow(EngineError);
  });
});

describe("bar widths", () => {
  test("a share of the widest, ignoring sign, never invisible", () => {
    // 6,364 / 26,667 = 23.9% -> 24. 1 / 26,667 is under 2, so it is drawn 2. Zero stays 0.
    expect(scaleBars([26_667, 6_364, -13_333.5, 1, 0])).toEqual([100, 24, 50, 2, 0]);
  });
  test("all zero draws nothing", () => {
    expect(scaleBars([0, 0])).toEqual([0, 0]);
    expect(scaleBars([])).toEqual([]);
  });
  test("a bad value is refused", () => {
    expect(() => scaleBars([Number.NaN])).toThrow(EngineError);
  });
});
