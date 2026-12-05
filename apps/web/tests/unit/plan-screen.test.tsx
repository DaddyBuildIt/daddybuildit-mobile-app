import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PlanView, standingText } from "@/app/app/more/plan/PlanView";
import { planHref, type PlanSummary } from "@/lib/plan";

const plan = (patch: Partial<PlanSummary> = {}): PlanSummary => ({
  state: "free",
  closedJobs: 2,
  freeLimit: 3,
  priceCents: 3900,
  enforced: true,
  ...patch,
});

describe("the Plan screen", () => {
  it("shows where the shop stands in words and in a bar", () => {
    render(<PlanView plan={plan()} />);
    expect(screen.getByText("2 of 3 free jobs closed")).toBeVisible();
    const bar = screen.getByRole("progressbar", { name: "Free jobs closed" });
    expect(bar).toHaveAttribute("aria-valuenow", "2");
    expect(bar).toHaveAttribute("aria-valuemax", "3");
    expect(screen.getByText("$39.00 a month")).toBeVisible();
    expect(screen.getByText(/nothing is charged/i)).toBeVisible();
  });

  it("says the app is free for now when the limit is not enforced", () => {
    render(<PlanView plan={plan({ enforced: false, state: "limit_reached", closedJobs: 3 })} />);
    expect(screen.getByText(/free for now/i)).toBeVisible();
    expect(screen.queryByText(/needs the paid plan/i)).toBeNull();
  });

  it("says what changes at the limit when it is reached", () => {
    render(<PlanView plan={plan({ state: "limit_reached", closedJobs: 3 })} />);
    expect(screen.getByText("3 of 3 free jobs closed")).toBeVisible();
    expect(screen.getByText(/Starting new jobs and sending new quotes now needs/)).toBeVisible();
    const kept = screen.getByRole("heading", { name: "What changes at the limit" }).parentElement!;
    for (const line of [
      "Seeing everything you have saved.",
      "Logging time and expenses on jobs already running.",
      "Closing out a job.",
      "Exporting your data.",
      "Deleting your account.",
    ]) {
      expect(within(kept).getByText(line)).toBeVisible();
    }
  });

  it("says which action was refused, only when the limit really is reached", () => {
    const reached = plan({ state: "limit_reached", closedJobs: 3 });
    const { rerender } = render(<PlanView plan={reached} refused="send_quote" />);
    expect(screen.getByText("You could not send a quote")).toBeVisible();
    rerender(<PlanView plan={reached} refused="start_job" />);
    expect(screen.getByText("You could not start a new job")).toBeVisible();
    rerender(<PlanView plan={plan()} refused="start_job" />);
    expect(screen.queryByText(/You could not/)).toBeNull();
  });

  it("shows a subscribed shop as paid, with no bar and no limit talk", () => {
    render(<PlanView plan={plan({ state: "subscribed", closedJobs: 5 })} />);
    expect(screen.getByText("You are on the paid plan.")).toBeVisible();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("has no button that pretends to take a payment", () => {
    render(<PlanView plan={plan({ state: "limit_reached", closedJobs: 3 })} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link", { name: /pay|subscribe|upgrade|buy/i })).toBeNull();
  });

  it("uses plain words and singular for one job", () => {
    expect(standingText(plan({ closedJobs: 0, freeLimit: 1 }))).toBe("0 of 1 free job closed");
    expect(planHref("start_job")).toBe("/app/more/plan?refused=start_job");
    expect(planHref()).toBe("/app/more/plan");
  });
});
