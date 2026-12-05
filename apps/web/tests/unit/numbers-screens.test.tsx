import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { CustomerHistoryResult, ThisWeekResult } from "@benchbook/engine";
import { ThisWeek } from "@/app/app/ThisWeek";
import { History } from "@/app/app/more/customers/[id]/History";
import { BookedSection, QuotesSection } from "@/app/app/more/numbers/OtherSections";

const week = (patch: Partial<ThisWeekResult> = {}): ThisWeekResult => ({
  minutesLogged: 505,
  hoursLogged: 8.42,
  waiting: { count: 3, valueCents: 184_560 },
  followUps: { count: 2, valueCents: 123_040 },
  finished: { count: 1, firstJobId: "job-1" },
  nearQuoted: { count: 0, firstJobId: null },
  changeFollowUps: { count: 0, differenceCents: 0, firstJobId: null },
  hourPaid: { jobs: 2, hourPaidCents: 11_668, versusShopRate: "above", shopRateCents: 7_104 },
  ...patch,
});

describe("this week on Today", () => {
  it("shows each figure with a plain sentence and a link to where to act", () => {
    render(<ThisWeek week={week()} />);
    const list = screen.getByRole("list", { name: "This week" });
    const link = (name: RegExp) => within(list).getByRole("link", { name });
    expect(link(/8\.42 hours logged/)).toHaveAttribute("href", "/app/jobs");
    expect(link(/3 quotes waiting for an answer/)).toHaveAttribute("href", "/app/quotes");
    expect(link(/3 quotes waiting for an answer/)).toHaveTextContent("$1,845.60");
    expect(link(/2 quotes to follow up/)).toHaveAttribute("href", "/app/more/numbers#follow-up");
    expect(link(/1 job finished, waiting to be closed out/)).toHaveAttribute(
      "href",
      "/app/jobs/job-1",
    );
    expect(link(/An hour paid \$116\.68/)).toHaveTextContent("Above your rate");
    expect(link(/An hour paid/)).toHaveTextContent("Your shop rate is $71.04.");
  });

  it("says what will appear to a shop with nothing yet", () => {
    render(
      <ThisWeek
        week={week({
          minutesLogged: 0,
          hoursLogged: 0,
          waiting: { count: 0, valueCents: 0 },
          followUps: { count: 0, valueCents: 0 },
          finished: { count: 0, firstJobId: null },
          nearQuoted: { count: 0, firstJobId: null },
          changeFollowUps: { count: 0, differenceCents: 0, firstJobId: null },
          hourPaid: null,
        })}
      />,
    );
    expect(screen.getByText(/This fills in as you go/)).toBeVisible();
    expect(screen.queryByRole("list", { name: "This week" })).toBeNull();
    expect(screen.getByRole("link", { name: "See your numbers" })).toHaveAttribute(
      "href",
      "/app/more/numbers",
    );
  });

  it("leaves out follow-ups and finished jobs when there are none", () => {
    render(
      <ThisWeek
        week={week({
          followUps: { count: 0, valueCents: 0 },
          finished: { count: 0, firstJobId: null },
          hourPaid: null,
        })}
      />,
    );
    expect(screen.queryByText(/to follow up/)).toBeNull();
    expect(screen.queryByText(/waiting to be closed out/)).toBeNull();
  });
});

describe("this week: jobs close to their time and changes that wait", () => {
  it("shows the close jobs and the late changes only when there are some, each linked to the job", () => {
    render(
      <ThisWeek
        week={week({
          nearQuoted: { count: 2, firstJobId: "job-9" },
          changeFollowUps: { count: 1, differenceCents: 15_000, firstJobId: "job-7" },
        })}
      />,
    );
    const list = screen.getByRole("list", { name: "This week" });
    const near = within(list).getByRole("link", { name: /2 jobs close to their quoted time/ });
    expect(near).toHaveAttribute("href", "/app/jobs/job-9");
    const change = within(list).getByRole("link", { name: /1 change to a job to follow up/ });
    expect(change).toHaveAttribute("href", "/app/jobs/job-7");
    expect(change).toHaveTextContent("It would add $150.00 to the job price.");
    // The change money is not the quotes' follow-up money.
    expect(within(list).getByRole("link", { name: /2 quotes to follow up/ })).toHaveTextContent(
      "$1,230.40",
    );
  });

  it("says a job is close in the singular, and a lower price in words", () => {
    render(
      <ThisWeek
        week={week({
          nearQuoted: { count: 1, firstJobId: "job-9" },
          changeFollowUps: { count: 1, differenceCents: -2_000, firstJobId: "job-7" },
        })}
      />,
    );
    expect(screen.getByRole("link", { name: /1 job close to its quoted time/ })).toBeVisible();
    expect(screen.getByText(/would take \$20\.00 off the job price/)).toBeVisible();
  });

  it("leaves both out when there are none", () => {
    render(<ThisWeek week={week()} />);
    expect(screen.queryByText(/close to (its|their) quoted time/)).toBeNull();
    expect(screen.queryByText(/change.* to a job to follow up/)).toBeNull();
  });
});

const quotes = {
  waiting: 2,
  won: 1,
  lost: 0,
  cancelled: 0,
  waitingValueCents: 86_520,
  wonValueCents: 61_520,
  winRatePercent: 100,
  medianDaysToYes: 1,
  byKind: [],
};

describe("quotes to follow up on the numbers screen", () => {
  it("lists them with days waiting, the price and a link to each quote", () => {
    render(
      <QuotesSection
        data={quotes}
        period="90d"
        followUps={{
          count: 1,
          valueCents: 25_000,
          quotes: [
            {
              id: "q-1",
              title: "Walnut table",
              customerName: "Maple Street Dental",
              priceCents: 25_000,
              daysWaiting: 8,
              opened: false,
              timesOpened: 0,
              daysSinceOpened: null,
            },
          ],
          changes: [],
          changesDifferenceCents: 0,
        }}
      />,
    );
    const row = screen.getByRole("link", { name: /Walnut table/ });
    expect(row).toHaveAttribute("href", "/app/quotes/q-1");
    expect(row).toHaveTextContent("Maple Street Dental. Waited 8 days.");
    expect(row).toHaveTextContent("$250.00");
  });

  it("lists a late change to a job under the quotes, labelled and linked to the job", () => {
    render(
      <QuotesSection
        data={quotes}
        period="90d"
        followUps={{
          count: 0,
          valueCents: 0,
          quotes: [],
          changes: [
            {
              id: "c-1",
              jobId: "job-5",
              title: "Walnut table",
              customerName: "Maple Street Dental",
              differenceCents: 12_000,
              daysWaiting: 6,
            },
          ],
          changesDifferenceCents: 12_000,
        }}
      />,
    );
    const row = screen.getByRole("link", { name: /Walnut table/ });
    expect(row).toHaveAttribute("href", "/app/jobs/job-5");
    expect(row).toHaveTextContent("Change to a job. Maple Street Dental. Waited 6 days.");
    expect(row).toHaveTextContent("Adds $120.00");
    expect(screen.getByText(/not counted as waiting/)).toBeVisible();
  });

  it("says plainly when none is late", () => {
    render(
      <QuotesSection
        data={quotes}
        period="90d"
        followUps={{ count: 0, valueCents: 0, quotes: [], changes: [], changesDifferenceCents: 0 }}
      />,
    );
    expect(screen.getByText(/No quote has gone more than 5 days without an answer/)).toBeVisible();
  });
});

describe("work booked", () => {
  const booked = {
    bookedMinutes: 0,
    bookedHours: 0,
    paceHoursPerWeek: 0,
    weeksBooked: null,
    moneyToComeCents: 0,
    finishedJobs: 2,
    finishedMoneyToComeCents: 90_000,
  };
  it("shows finished jobs as their own line even with nothing else booked", () => {
    render(<BookedSection data={booked} weeks={4} />);
    expect(screen.queryByText(/Nothing is booked right now/)).toBeNull();
    const line = screen.getByText("Finished, waiting to be closed out").closest("li")!;
    expect(line).toHaveTextContent("$900.00");
    expect(line).toHaveTextContent("Still to come on 2 finished jobs");
  });
  it("leaves the line out when no job is finished", () => {
    render(
      <BookedSection data={{ ...booked, finishedJobs: 0, moneyToComeCents: 5_000 }} weeks={4} />,
    );
    expect(screen.queryByText("Finished, waiting to be closed out")).toBeNull();
  });
});

describe("a customer's history", () => {
  const data: CustomerHistoryResult = {
    quotes: [
      {
        id: "q1",
        title: "Coat rack",
        outcome: "waiting",
        priceCents: 61_520,
        sentAtMs: 1_765_000_000_000,
      },
      { id: "q2", title: "Desk", outcome: "won", priceCents: 61_520, sentAtMs: 1_764_000_000_000 },
    ],
    won: 1,
    lost: 0,
    waiting: 1,
    cancelled: 0,
    jobs: [
      {
        id: "j1",
        title: "Desk",
        closedAtMs: 1_764_500_000_000,
        billedCents: 61_520,
        hourPaidCents: 9_322,
      },
    ],
    totalBilledCents: 61_520,
    totalHours: 3.17,
    hourPaidCents: 9_322,
    versusShopRate: "above",
  };
  it("shows quotes and jobs as links, the total billed and what an hour paid", () => {
    render(<History name="Maple Street Dental" data={data} timeZone="America/New_York" />);
    expect(screen.getByRole("link", { name: /Coat rack/ })).toHaveAttribute(
      "href",
      "/app/quotes/q1",
    );
    expect(
      within(screen.getByRole("list", { name: "Their closed jobs" })).getByRole("link"),
    ).toHaveAttribute("href", "/app/jobs/j1");
    const figures = screen.getByRole("list", { name: "Their history in numbers" });
    expect(figures).toHaveTextContent("Billed$615.20");
    expect(figures).toHaveTextContent("An hour paid$93.22");
    expect(
      screen.getByText(/billed \$615\.20, and an hour paid \$93\.22 over 3\.17 hours/),
    ).toBeVisible();
  });
  it("says what will appear for a customer with no history", () => {
    render(
      <History
        name="Maple Street Dental"
        timeZone="America/New_York"
        data={{
          ...data,
          quotes: [],
          jobs: [],
          won: 0,
          waiting: 0,
          totalBilledCents: 0,
          hourPaidCents: null,
          versusShopRate: null,
        }}
      />,
    );
    expect(screen.getByText(/Nothing yet/)).toBeVisible();
  });
});
