import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CUSTOMER_SOURCES,
  LOST_REASONS,
  OVER_REASONS,
  type LostReasonsResult,
  type OverReasonsResult,
  type SourceWinsResult,
} from "@benchbook/engine";

const post = vi.fn();
const patch = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/lib/api-client", () => ({
  apiPost: (...a: unknown[]) => post(...a),
  apiPatch: (...a: unknown[]) => patch(...a),
  apiGet: vi.fn(),
  apiDelete: vi.fn(),
}));

import { ClosedCard } from "@/app/app/jobs/[id]/ClosedCard";
import { CloseOutCard } from "@/app/app/jobs/[id]/CloseOutCard";
import type { JobEnv } from "@/app/app/jobs/[id]/env";
import { CustomerEditor } from "@/app/app/more/customers/CustomerEditor";
import { LostSection, OverSection, SourcesSection } from "@/app/app/more/numbers/FactsSections";
import { QuotesSection } from "@/app/app/more/numbers/OtherSections";
import { SentQuote } from "@/app/app/quotes/[id]/SentQuote";
import type { CustomerView } from "@/lib/customers";
import type { QuoteDetail } from "@/lib/quotes";
import type { SentInfo } from "@/lib/sending";

beforeEach(() => {
  post.mockReset();
  patch.mockReset();
  post.mockResolvedValue({ ok: true, data: { customer: { name: "Pat" } } });
  patch.mockResolvedValue({ ok: true, data: { customer: { name: "Pat" } } });
});

// ---------------------------------------------------------------- numbers sections

const lost = (patch: Partial<LostReasonsResult> = {}): LostReasonsResult => ({
  lost: 3,
  lostValueCents: 90_000,
  byReason: LOST_REASONS.map((reason) => ({
    reason,
    quotes: reason === "price" ? 2 : 0,
    valueCents: reason === "price" ? 60_000 : 0,
  })),
  noReason: { quotes: 1, valueCents: 30_000 },
  ...patch,
});

describe("why quotes were lost", () => {
  it("lists each reason with its count and money, and a no-reason row", () => {
    render(<LostSection data={lost()} period="90d" />);
    const list = screen.getByRole("list", { name: "Why quotes were lost" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(list).toHaveTextContent("Price");
    expect(list).toHaveTextContent("2 quotes, $600.00");
    expect(list).toHaveTextContent("No reason given");
    expect(list).toHaveTextContent("1 quote, $300.00");
    expect(
      screen.getByText(/You lost 3 quotes in the last 90 days, worth \$900\.00/),
    ).toBeVisible();
  });
  it("says one calm sentence when nothing was lost", () => {
    render(
      <LostSection
        data={lost({
          lost: 0,
          lostValueCents: 0,
          byReason: LOST_REASONS.map((reason) => ({ reason, quotes: 0, valueCents: 0 })),
          noReason: { quotes: 0, valueCents: 0 },
        })}
        period="year"
      />,
    );
    expect(screen.getByText(/No quote was lost in the last 12 months/)).toBeVisible();
    expect(screen.queryByRole("list")).toBeNull();
  });
});

const over = (patch: Partial<OverReasonsResult> = {}): OverReasonsResult => ({
  jobs: 5,
  ranOver: 3,
  minutesOver: 270,
  byReason: OVER_REASONS.map((reason) => ({
    reason,
    jobs: reason === "rework" ? 2 : 0,
    minutesOver: reason === "rework" ? 200 : 0,
  })),
  noReason: { jobs: 1, minutesOver: 70 },
  ...patch,
});

describe("why jobs ran over", () => {
  it("shows how many ran over, the time over and each reason", () => {
    render(<OverSection data={over()} period="all" />);
    expect(screen.getByText(/3 jobs of 5 ran over its quoted time so far/)).toBeVisible();
    const figures = screen.getByRole("list", { name: "Jobs that ran over" });
    expect(figures).toHaveTextContent("4 h 30 min");
    const list = screen.getByRole("list", { name: "Why jobs ran over" });
    expect(list).toHaveTextContent("Had to redo work");
    expect(list).toHaveTextContent("2 jobs, 3 h 20 min over");
    expect(list).toHaveTextContent("No reason given");
  });
  it("says so when no job ran over, and when nothing is closed", () => {
    const none = over({ ranOver: 0, minutesOver: 0 });
    const { unmount } = render(<OverSection data={none} period="90d" />);
    expect(screen.getByText(/No job ran over its quoted time in the last 90 days/)).toBeVisible();
    unmount();
    render(<OverSection data={over({ jobs: 0, ranOver: 0, minutesOver: 0 })} period="90d" />);
    expect(screen.getByText(/Close out a job that took longer than quoted/)).toBeVisible();
  });
});

const sources = (patch: Partial<SourceWinsResult> = {}): SourceWinsResult => ({
  bySource: CUSTOMER_SOURCES.map((source) => ({
    source,
    won: source === "website" ? 2 : source === "social" ? 0 : 0,
    lost: source === "website" ? 1 : source === "social" ? 2 : 0,
    wonValueCents: source === "website" ? 120_000 : 0,
    winRatePercent: source === "website" ? 67 : source === "social" ? 0 : null,
  })),
  noSource: { won: 0, lost: 0, wonValueCents: 0, winRatePercent: null },
  ...patch,
});

describe("where your work comes from", () => {
  it("shows won, lost, money won and the win rate per source", () => {
    render(<SourcesSection data={sources()} period="90d" />);
    const list = screen.getByRole("list", { name: "Where your work comes from" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(list).toHaveTextContent("My website");
    expect(list).toHaveTextContent("67% won");
    expect(list).toHaveTextContent("Won 2, lost 1. $1,200.00 won.");
    expect(list).toHaveTextContent("Social media");
    expect(list).toHaveTextContent("0% won");
  });
  it("shows no figure, never 0%, when the engine gives no win rate", () => {
    render(
      <SourcesSection
        data={sources({
          bySource: sources().bySource.map((r) => ({ ...r, won: 0, lost: 0 })),
          noSource: { won: 0, lost: 0, wonValueCents: 0, winRatePercent: null },
        })}
        period="90d"
      />,
    );
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.getByText(/No quote was won or lost in the last 90 days/)).toBeVisible();
    expect(screen.queryByText(/0%/)).toBeNull();
  });
  it("names the row for customers whose source was not said", () => {
    render(
      <SourcesSection
        data={sources({
          noSource: { won: 1, lost: 0, wonValueCents: 5_000, winRatePercent: 100 },
        })}
        period="90d"
      />,
    );
    expect(screen.getByText("Not said")).toBeVisible();
  });
});

describe("quotes to follow up carry a note from the opening", () => {
  it("says opened two days ago, opened today and not opened yet", () => {
    const base = { priceCents: 10_000, daysWaiting: 8, customerName: "Pat" };
    render(
      <QuotesSection
        data={{
          waiting: 3,
          won: 0,
          lost: 0,
          cancelled: 0,
          waitingValueCents: 30_000,
          wonValueCents: 0,
          winRatePercent: null,
          medianDaysToYes: null,
          byKind: [],
        }}
        period="90d"
        followUps={{
          count: 3,
          valueCents: 30_000,
          quotes: [
            { ...base, id: "a", title: "A", opened: true, timesOpened: 2, daysSinceOpened: 2 },
            { ...base, id: "b", title: "B", opened: true, timesOpened: 1, daysSinceOpened: 0 },
            { ...base, id: "c", title: "C", opened: false, timesOpened: 0, daysSinceOpened: null },
          ],
          changes: [],
          changesDifferenceCents: 0,
        }}
      />,
    );
    expect(screen.getByRole("link", { name: /^A/ })).toHaveTextContent(
      "Opened 2 days ago, no answer yet",
    );
    expect(screen.getByRole("link", { name: /^B/ })).toHaveTextContent("Opened today");
    expect(screen.getByRole("link", { name: /^C/ })).toHaveTextContent("Not opened yet");
  });
});

// ---------------------------------------------------------------- the quote page

function sentQuote(over: Partial<QuoteDetail> = {}, info: Partial<SentInfo> = {}) {
  const detail = {
    id: "q1",
    title: "Walnut table",
    status: "sent",
    customer: null,
    version: { versionNo: 1, result: { priceCents: 100_000, depositCents: 0 } },
    ...over,
  } as unknown as QuoteDetail;
  const sentInfo: SentInfo = {
    sentAt: "2026-12-01T15:00:00Z",
    links: [],
    approval: null,
    closedByHand: null,
    hasJob: false,
    jobId: null,
    ...info,
  };
  return <SentQuote detail={detail} info={sentInfo} timeZone="America/New_York" />;
}

describe("the sent quote page", () => {
  it("asks why they said no as optional choices, nothing chosen, and sends the choice", async () => {
    render(sentQuote());
    await userEvent.click(screen.getByRole("button", { name: "They said no" }));
    const group = screen.getByRole("group", { name: "Why did they say no?" });
    expect(within(group).getAllByRole("radio")).toHaveLength(6);
    expect(
      within(group)
        .getAllByRole("radio")
        .filter((r) => (r as HTMLInputElement).checked),
    ).toEqual([]);
    expect(screen.getByText("Optional. You can skip this.")).toBeVisible();
    await userEvent.click(within(group).getByLabelText("Went with someone else"));
    await userEvent.click(screen.getByRole("button", { name: "Yes, they said no" }));
    expect(post).toHaveBeenCalledWith("/api/v1/quotes/q1/close", {
      outcome: "declined",
      lostReason: "went_elsewhere",
    });
  });
  it("marks it lost with no reason when none is chosen, or when the choice is cleared", async () => {
    render(sentQuote());
    await userEvent.click(screen.getByRole("button", { name: "They said no" }));
    await userEvent.click(screen.getByLabelText("Price"));
    await userEvent.click(screen.getByRole("button", { name: "Clear my choice" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes, they said no" }));
    expect(post).toHaveBeenCalledWith("/api/v1/quotes/q1/close", { outcome: "declined" });
  });
  it("does not ask for a reason when marking it approved or cancelled", async () => {
    render(sentQuote());
    await userEvent.click(screen.getByRole("button", { name: "They said yes in person" }));
    expect(screen.queryByText("Why did they say no?")).toBeNull();
  });
  it("shows the saved reason on a declined quote", () => {
    render(
      sentQuote(
        { status: "declined", lostReason: "timing" },
        { closedByHand: { outcome: "declined", at: "2026-12-02T15:00:00Z", by: "Sam" } },
      ),
    );
    expect(screen.getByText("Timing")).toBeVisible();
  });
  it("says whether the customer opened the link, only when there is a link", () => {
    const { unmount } = render(sentQuote({ opened: null }));
    expect(screen.queryByText(/opened/i)).toBeNull();
    unmount();
    const link = { linkCreatedAt: "2026-12-01T15:00:00Z", firstOpenedAt: null, lastOpenedAt: null };
    const { unmount: again } = render(sentQuote({ opened: { ...link, timesOpened: 0 } }));
    expect(screen.getByText("Not opened yet.")).toBeVisible();
    again();
    render(
      sentQuote({
        opened: {
          ...link,
          firstOpenedAt: "2026-12-02T15:00:00Z",
          lastOpenedAt: "2026-12-03T21:10:00Z",
          timesOpened: 3,
        },
      }),
    );
    expect(screen.getByText("Opened 3 times. Last opened Dec 3, 2026, 4:10 PM.")).toBeVisible();
  });
});

// ---------------------------------------------------------------- the close-out

function jobEnv(quoted: number, actual: number, closeout: object | null = null): JobEnv {
  return {
    job: {
      id: "j1",
      status: closeout ? "closed" : "done",
      changeOrders: [],
      progress: {
        priceCents: 100_000,
        closeout: {
          stages: [],
          working: [],
          totalQuotedMinutes: quoted,
          totalActualMinutes: actual,
          differenceMinutes: actual - quoted,
          profitPerHourCents: null,
          materialsGapCents: 0,
          extrasGapCents: 0,
        },
        quotedMaterialsCents: 0,
        quotedExtrasCents: 0,
        actualMaterialsCents: 0,
        actualExtrasCents: 0,
        actualCostCents: 0,
        check: null,
      },
      closeout,
    },
    timeZone: "America/New_York",
    waiting: [],
    timer: { running: null },
    setJob: vi.fn(),
    setLessons: vi.fn(),
  } as unknown as JobEnv;
}

describe("the close-out", () => {
  it("asks why it ran over only when the logged minutes are more than the quoted", async () => {
    render(<CloseOutCard env={jobEnv(120, 150)} />);
    await userEvent.click(screen.getByRole("button", { name: "Close out this job" }));
    const group = screen.getByRole("group", { name: "Why did it run over?" });
    expect(within(group).getAllByRole("radio")).toHaveLength(6);
    await userEvent.click(within(group).getByLabelText("Interruptions"));
    await userEvent.click(screen.getByRole("button", { name: "Yes, close out this job" }));
    expect(post.mock.calls[0]![0]).toBe("/api/v1/jobs/j1/close-out");
    expect(post.mock.calls[0]![1]).toEqual({ overReason: "interruptions" });
  });
  it("closes with an empty body when no reason is chosen", async () => {
    render(<CloseOutCard env={jobEnv(120, 150)} />);
    await userEvent.click(screen.getByRole("button", { name: "Close out this job" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes, close out this job" }));
    expect(post.mock.calls[0]![1]).toEqual({});
  });
  it("does not ask when the job did not run over", async () => {
    for (const [q, a] of [
      [120, 120],
      [120, 90],
    ] as const) {
      const { unmount } = render(<CloseOutCard env={jobEnv(q, a)} />);
      await userEvent.click(screen.getByRole("button", { name: "Close out this job" }));
      expect(screen.queryByText("Why did it run over?")).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Yes, close out this job" }));
      expect(post.mock.calls.at(-1)![1]).toEqual({});
      unmount();
    }
  });
  it("shows the saved reason on the closed job", () => {
    const closeout = {
      id: "c1",
      closedAt: "2026-12-04T15:00:00Z",
      engineVersion: "1",
      priceCents: 100_000,
      actualCostCents: 0,
      profitPerHourCents: null,
      snapshot: null,
      overReason: "materials",
    };
    render(<ClosedCard env={jobEnv(120, 150, closeout)} />);
    expect(screen.getByText("Why it ran over:")).toBeVisible();
    expect(screen.getByText("Materials")).toBeVisible();
  });
  it("shows nothing about a reason when none was given", () => {
    const closeout = {
      id: "c1",
      closedAt: "2026-12-04T15:00:00Z",
      engineVersion: "1",
      priceCents: 100_000,
      actualCostCents: 0,
      profitPerHourCents: null,
      snapshot: null,
      overReason: null,
    };
    render(<ClosedCard env={jobEnv(120, 150, closeout)} />);
    expect(screen.queryByText(/Why it ran over/)).toBeNull();
  });
});

// ---------------------------------------------------------------- the customer form

const person = (source: CustomerView["source"]): CustomerView => ({
  id: "c1",
  name: "Pat",
  email: null,
  phone: null,
  note: null,
  source,
  createdAt: "2026-12-01T15:00:00Z",
  updatedAt: "2026-12-01T15:00:00Z",
});

describe("where a customer came from", () => {
  it("sends the chosen source when adding, and null when none is chosen", async () => {
    const { unmount } = render(
      <CustomerEditor customer={null} onDone={vi.fn()} onClose={vi.fn()} />,
    );
    await userEvent.type(screen.getByLabelText("Name"), "Pat");
    await userEvent.click(screen.getByLabelText("A show or market"));
    await userEvent.click(screen.getByRole("button", { name: "Add this customer" }));
    expect(post.mock.calls[0]![1]).toMatchObject({ name: "Pat", source: "show_or_market" });
    unmount();
    post.mockClear();
    render(<CustomerEditor customer={null} onDone={vi.fn()} onClose={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Name"), "Lee");
    await userEvent.click(screen.getByRole("button", { name: "Add this customer" }));
    expect(post.mock.calls[0]![1]).toMatchObject({ source: null });
  });
  it("shows the saved source on edit and clears it with a null", async () => {
    render(<CustomerEditor customer={person("website")} onDone={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByLabelText("My website")).toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Clear my choice" }));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(patch.mock.calls[0]![0]).toBe("/api/v1/customers/c1");
    expect(patch.mock.calls[0]![1]).toMatchObject({ source: null });
  });
});
