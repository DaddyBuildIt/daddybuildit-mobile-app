// Shop numbers from the facts collected with one tap. Each figure is worked by hand above it.
import { describe, expect, test } from "vitest";
import {
  computeFollowUps,
  computeLostReasons,
  computeOverReasons,
  computeQuoteOutcomes,
  computeWinsBySource,
  CUSTOMER_SOURCES,
  EngineError,
  LOST_REASONS,
  OVER_REASONS,
  type LostQuoteFigures,
  type OverJobFigures,
  type SourceQuoteFigures,
} from "../src/index";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = 40 * DAY;

describe("the fixed lists", () => {
  test("are the codes the database checks, in this order", () => {
    expect(LOST_REASONS).toEqual([
      "price",
      "timing",
      "went_elsewhere",
      "no_answer",
      "changed_mind",
      "other",
    ]);
    expect(OVER_REASONS).toEqual([
      "underestimated",
      "customer_changes",
      "materials",
      "rework",
      "interruptions",
      "other",
    ]);
    expect(CUSTOMER_SOURCES).toEqual([
      "word_of_mouth",
      "repeat",
      "website",
      "social",
      "marketplace",
      "show_or_market",
      "other",
    ]);
  });
});

describe("why quotes were lost", () => {
  // Lost: two declined for price (40,000 + 25,000 = 65,000), one declined for timing (12,500),
  // one declined with no reason (8,000) and one expired (3,000, never a reason).
  // 5 lost, 65,000 + 12,500 + 8,000 + 3,000 = 88,500. The won, waiting and cancelled ones are not lost.
  const quotes: LostQuoteFigures[] = [
    { status: "declined", priceCents: 40_000, lostReason: "price" },
    { status: "declined", priceCents: 12_500, lostReason: "timing" },
    { status: "declined", priceCents: 25_000, lostReason: "price" },
    { status: "declined", priceCents: 8_000, lostReason: null },
    { status: "expired", priceCents: 3_000 },
    { status: "approved", priceCents: 90_000 },
    { status: "sent", priceCents: 11_000 },
    { status: "cancelled", priceCents: 7_000 },
  ];
  test("counts each reason and sums its prices, in the fixed order", () => {
    expect(computeLostReasons({ quotes })).toEqual({
      lost: 5,
      lostValueCents: 88_500,
      byReason: [
        { reason: "price", quotes: 2, valueCents: 65_000 },
        { reason: "timing", quotes: 1, valueCents: 12_500 },
        { reason: "went_elsewhere", quotes: 0, valueCents: 0 },
        { reason: "no_answer", quotes: 0, valueCents: 0 },
        { reason: "changed_mind", quotes: 0, valueCents: 0 },
        { reason: "other", quotes: 0, valueCents: 0 },
      ],
      noReason: { quotes: 2, valueCents: 11_000 },
    });
  });
  test("lost is the same count as how quotes end", () => {
    const outcomes = computeQuoteOutcomes({
      quotes: quotes.map((q) => ({
        ...q,
        kindId: null,
        kindName: null,
        firstSentAtMs: 0,
        approvedAtMs: null,
      })),
    });
    expect(computeLostReasons({ quotes }).lost).toBe(outcomes.lost);
  });
  test("nothing lost is all zeros", () => {
    const r = computeLostReasons({ quotes: [] });
    expect(r.lost).toBe(0);
    expect(r.byReason.every((x) => x.quotes === 0 && x.valueCents === 0)).toBe(true);
    expect(r.noReason).toEqual({ quotes: 0, valueCents: 0 });
  });
  test("refuses a reason that is not on the list, and a status no sent quote has", () => {
    expect(() =>
      computeLostReasons({
        quotes: [{ status: "declined", priceCents: 1, lostReason: "too dear" as never }],
      }),
    ).toThrow(EngineError);
    expect(() =>
      computeLostReasons({ quotes: [{ status: "draft" as never, priceCents: 1 }] }),
    ).toThrow(EngineError);
  });
});

describe("why jobs ran over", () => {
  // Job 1: quoted 240 + 300 = 540, actual 300 + 360 = 660: 120 over, underestimated.
  // Job 2: quoted 120, actual 90: under, so not counted, even with a reason.
  // Job 3: quoted 60.5, actual 61: 0.5 over, underestimated. Job 4: quoted 100, actual 130.25:
  // 30.25 over, rework. Job 5: quoted 50, actual 95: 45 over, no reason. Job 6: exactly on: not over.
  // Underestimated: 120 + 0.5 = 120.5, rounded once: 121 (half up). Rework: 30.25 -> 30.
  // All over: 120 + 0.5 + 30.25 + 45 = 195.75, rounded once: 196.
  const jobs: OverJobFigures[] = [
    {
      quotedMinutesByStage: { Milling: 240, Joinery: 300 },
      actualMinutesByStage: { Milling: 300, Joinery: 360 },
      overReason: "underestimated",
    },
    {
      quotedMinutesByStage: { Milling: 120 },
      actualMinutesByStage: { Milling: 90 },
      overReason: "materials",
    },
    {
      quotedMinutesByStage: { Design: 60.5 },
      actualMinutesByStage: { Design: 61 },
      overReason: "underestimated",
    },
    {
      quotedMinutesByStage: { Finish: 100 },
      actualMinutesByStage: { Finish: 130.25 },
      overReason: "rework",
    },
    { quotedMinutesByStage: { Finish: 50 }, actualMinutesByStage: { Finish: 95 } },
    {
      quotedMinutesByStage: { Finish: 50 },
      actualMinutesByStage: { Finish: 50 },
      overReason: null,
    },
  ];
  test("counts the jobs that ran over by reason, with the minutes over summed then rounded once", () => {
    expect(computeOverReasons({ jobs })).toEqual({
      jobs: 6,
      ranOver: 4,
      minutesOver: 196,
      byReason: [
        { reason: "underestimated", jobs: 2, minutesOver: 121 },
        { reason: "customer_changes", jobs: 0, minutesOver: 0 },
        { reason: "materials", jobs: 0, minutesOver: 0 },
        { reason: "rework", jobs: 1, minutesOver: 30 },
        { reason: "interruptions", jobs: 0, minutesOver: 0 },
        { reason: "other", jobs: 0, minutesOver: 0 },
      ],
      noReason: { jobs: 1, minutesOver: 45 },
    });
  });
  test("a job is over on its total, not on one stage", () => {
    // Milling ran 60 over, Joinery 70 under: 10 under in all, so not over.
    const r = computeOverReasons({
      jobs: [
        {
          quotedMinutesByStage: { Milling: 100, Joinery: 200 },
          actualMinutesByStage: { Milling: 160, Joinery: 130 },
          overReason: "rework",
        },
      ],
    });
    expect(r.ranOver).toBe(0);
    expect(r.minutesOver).toBe(0);
    // A stage logged but never quoted counts toward the actual total.
    const extra = computeOverReasons({
      jobs: [
        {
          quotedMinutesByStage: { Milling: 100 },
          actualMinutesByStage: { Milling: 100, Sanding: 15 },
        },
      ],
    });
    expect(extra.noReason).toEqual({ jobs: 1, minutesOver: 15 });
  });
  test("refuses a reason that is not on the list, and minutes that cannot be read", () => {
    expect(() =>
      computeOverReasons({
        jobs: [
          {
            quotedMinutesByStage: { A: 1 },
            actualMinutesByStage: { A: 2 },
            overReason: "weather" as never,
          },
        ],
      }),
    ).toThrow(EngineError);
    expect(() =>
      computeOverReasons({
        jobs: [{ quotedMinutesByStage: { A: -1 }, actualMinutesByStage: { A: 2 } }],
      }),
    ).toThrow(EngineError);
  });
});

describe("won value and win rate by where customers came from", () => {
  // Word of mouth: won 50,000 and 30,000, lost 1 (declined): 2 of 3 = 66.67% -> 67%, 80,000 won.
  // Website: won 1 (20,000), lost 1 (expired): 1 of 2 = 50%. Social: lost 2: 0%, nothing won.
  // Repeat: one waiting and one cancelled only: no rate. No source: won 1 (10,000), lost 2: 1 of 3 = 33%.
  const quotes: SourceQuoteFigures[] = [
    { status: "approved", priceCents: 50_000, customerSource: "word_of_mouth" },
    { status: "approved", priceCents: 30_000, customerSource: "word_of_mouth" },
    { status: "declined", priceCents: 9_000, customerSource: "word_of_mouth" },
    { status: "approved", priceCents: 20_000, customerSource: "website" },
    { status: "expired", priceCents: 4_000, customerSource: "website" },
    { status: "declined", priceCents: 4_000, customerSource: "social" },
    { status: "declined", priceCents: 6_000, customerSource: "social" },
    { status: "sent", priceCents: 15_000, customerSource: "repeat" },
    { status: "cancelled", priceCents: 15_000, customerSource: "repeat" },
    { status: "approved", priceCents: 10_000, customerSource: null },
    { status: "declined", priceCents: 5_000 },
    { status: "declined", priceCents: 5_000, customerSource: null },
  ];
  test("works each source's won value and win rate", () => {
    const r = computeWinsBySource({ quotes });
    const none = { won: 0, lost: 0, wonValueCents: 0, winRatePercent: null };
    expect(r).toEqual({
      bySource: [
        { source: "word_of_mouth", won: 2, lost: 1, wonValueCents: 80_000, winRatePercent: 67 },
        { source: "repeat", ...none },
        { source: "website", won: 1, lost: 1, wonValueCents: 20_000, winRatePercent: 50 },
        { source: "social", won: 0, lost: 2, wonValueCents: 0, winRatePercent: 0 },
        { source: "marketplace", ...none },
        { source: "show_or_market", ...none },
        { source: "other", ...none },
      ],
      noSource: { won: 1, lost: 2, wonValueCents: 10_000, winRatePercent: 33 },
    });
  });
  test("adds up to how quotes end, and rounds half up like the win rate there", () => {
    const r = computeWinsBySource({ quotes });
    const outcomes = computeQuoteOutcomes({
      quotes: quotes.map((q) => ({
        status: q.status,
        priceCents: q.priceCents,
        kindId: null,
        kindName: null,
        firstSentAtMs: 0,
        approvedAtMs: null,
      })),
    });
    const all = [...r.bySource, r.noSource];
    expect(all.reduce((n, s) => n + s.won, 0)).toBe(outcomes.won);
    expect(all.reduce((n, s) => n + s.lost, 0)).toBe(outcomes.lost);
    expect(all.reduce((n, s) => n + s.wonValueCents, 0)).toBe(outcomes.wonValueCents);
    // 1 of 8 is 12.5%: half up to 13.
    const eight: SourceQuoteFigures[] = [
      { status: "approved", priceCents: 1, customerSource: "other" },
      ...Array.from({ length: 7 }, () => ({
        status: "declined" as const,
        priceCents: 1,
        customerSource: "other" as const,
      })),
    ];
    expect(computeWinsBySource({ quotes: eight }).bySource[6]!.winRatePercent).toBe(13);
  });
  test("refuses a source that is not on the list", () => {
    expect(() =>
      computeWinsBySource({
        quotes: [{ status: "approved", priceCents: 1, customerSource: "cousin" as never }],
      }),
    ).toThrow(EngineError);
  });
});

describe("quotes to follow up say whether they were opened", () => {
  // Now is day 40. q1 sent 9 days ago, opened 3 times, last 3 days 5 hours ago (3 whole days).
  // q2 sent 7 days ago, never opened. q3 sent 2 days ago and opened: not late, so not listed.
  test("opened 3 days ago, against not opened yet", () => {
    const r = computeFollowUps({
      nowMs: NOW,
      quotes: [
        {
          id: "q1",
          priceCents: 10_000,
          sentAtMs: NOW - 9 * DAY,
          lastOpenedAtMs: NOW - 3 * DAY - 5 * HOUR,
          timesOpened: 3,
        },
        {
          id: "q2",
          priceCents: 20_000,
          sentAtMs: NOW - 7 * DAY,
          lastOpenedAtMs: null,
          timesOpened: 0,
        },
        {
          id: "q3",
          priceCents: 5_000,
          sentAtMs: NOW - 2 * DAY,
          lastOpenedAtMs: NOW - DAY,
          timesOpened: 1,
        },
      ],
    });
    expect(r).toEqual({
      count: 2,
      valueCents: 30_000,
      quotes: [
        {
          id: "q1",
          priceCents: 10_000,
          daysWaiting: 9,
          opened: true,
          timesOpened: 3,
          daysSinceOpened: 3,
        },
        {
          id: "q2",
          priceCents: 20_000,
          daysWaiting: 7,
          opened: false,
          timesOpened: 0,
          daysSinceOpened: null,
        },
      ],
    });
  });
  test("opened within the last day is 0 days ago", () => {
    const r = computeFollowUps({
      nowMs: NOW,
      quotes: [
        {
          id: "q",
          priceCents: 1,
          sentAtMs: NOW - 6 * DAY,
          lastOpenedAtMs: NOW - HOUR,
          timesOpened: 1,
        },
      ],
    });
    expect(r.quotes[0]!.daysSinceOpened).toBe(0);
  });
  test("refuses a count with no time, a time with no count, and a time that is not one", () => {
    for (const bad of [
      { lastOpenedAtMs: null, timesOpened: 2 },
      { lastOpenedAtMs: NOW - DAY, timesOpened: 0 },
      { lastOpenedAtMs: -5, timesOpened: 1 },
      { lastOpenedAtMs: NOW - DAY, timesOpened: 1.5 },
    ]) {
      expect(() =>
        computeFollowUps({
          nowMs: NOW,
          quotes: [{ id: "q", priceCents: 1, sentAtMs: NOW - 9 * DAY, ...bad }],
        }),
      ).toThrow(EngineError);
    }
  });
});
