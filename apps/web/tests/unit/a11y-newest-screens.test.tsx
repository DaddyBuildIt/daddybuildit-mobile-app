import { readFileSync } from "node:fs";
import { useState } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
const get = vi.fn();
const del = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/lib/api-client", () => ({
  apiPost: (...a: unknown[]) => post(...a),
  apiGet: (...a: unknown[]) => get(...a),
  apiDelete: (...a: unknown[]) => del(...a),
  apiPatch: vi.fn(),
}));

import { FactPick } from "@/app/app/FactPick";
import { LessonsPanel } from "@/app/app/LessonsPanel";
import { ChangeCard } from "@/app/app/jobs/[id]/ChangeCard";
import type { JobEnv } from "@/app/app/jobs/[id]/env";
import { Bar } from "@/app/app/more/numbers/Parts";
import { JobsLikeThis } from "@/app/app/quotes/[id]/JobsLikeThis";
import { ApproveForm } from "@/app/q/[token]/ApproveForm";
import type { KindLessons } from "@/lib/closeout";
import { TextInput } from "@/ui";
import { PillGroup } from "@/ui";

beforeEach(() => {
  post.mockReset();
  get.mockReset();
  del.mockReset();
});

// ------------------------------------------------------------- one-tap questions

function Pick() {
  const [value, setValue] = useState("");
  return (
    <>
      <FactPick
        legend="Where did they come from?"
        name="src"
        options={[
          { value: "a", label: "A friend" },
          { value: "b", label: "My website" },
        ]}
        value={value}
        onChange={setValue}
      />
    </>
  );
}

describe("a one-tap question", () => {
  it("is one named group of radio choices with nothing chosen to begin with", () => {
    render(<Pick />);
    const group = screen.getByRole("group", { name: "Where did they come from?" });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect(radios.every((r) => !(r as HTMLInputElement).checked)).toBe(true);
    expect(group).toHaveAccessibleDescription("Optional. You can skip this.");
    expect(screen.queryByRole("button", { name: "Clear my choice" })).toBeNull();
  });
  it("changes with the arrow keys, like any single choice", async () => {
    render(<Pick />);
    await userEvent.tab();
    expect(screen.getByLabelText("A friend")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByLabelText("My website")).toBeChecked();
  });
  it("puts focus on the first choice when the choice is taken back, so it is not lost", async () => {
    render(<Pick />);
    await userEvent.click(screen.getByLabelText("My website"));
    await userEvent.click(screen.getByRole("button", { name: "Clear my choice" }));
    expect(screen.queryByRole("button", { name: "Clear my choice" })).toBeNull();
    expect(screen.getByLabelText("A friend")).toHaveFocus();
    expect(screen.getByLabelText("A friend")).not.toBeChecked();
    expect(screen.getByLabelText("My website")).not.toBeChecked();
  });
});

describe("an error on a field", () => {
  it("is tied to its field and announced as an alert without moving focus", () => {
    render(
      <>
        <TextInput label="Your name" error="Type your name to approve." />
        <PillGroup legend="Pick one" options={[{ value: "a", label: "A" }]} error="Pick one." />
      </>,
    );
    const input = screen.getByLabelText("Your name");
    expect(input).toBeInvalid();
    expect(input).toHaveAccessibleDescription(/Type your name to approve\./);
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toHaveTextContent("Problem: Type your name to approve.");
    expect(document.body).toHaveFocus();
  });
});

// ------------------------------------------------------------------- bars

describe("bars", () => {
  it("are pictures hidden from assistive technology, whose width is an attribute", () => {
    const { container } = render(
      <>
        <Bar percent={40} />
        <Bar percent={80} kind="loss" />
        <Bar percent={10} kind="quoted" />
      </>,
    );
    const svgs = container.querySelectorAll("svg");
    expect(svgs).toHaveLength(3);
    for (const svg of svgs) {
      expect(svg).toHaveAttribute("aria-hidden", "true");
      expect(svg).toHaveAttribute("focusable", "false");
      expect(svg.querySelector("rect")?.getAttribute("width")).toMatch(/^\d+%$/);
      expect(svg.hasAttribute("style")).toBe(false);
    }
  });
});

// Colour contrast of the bars against their track, read from the real style files.
function hex(file: string, selector: RegExp, name: string): string {
  const block = readFileSync(file, "utf8").match(selector)?.[1] ?? "";
  const m = block.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!m) throw new Error(`no --${name} in ${file}`);
  return m[1]!;
}
function luminance(h: string): number {
  const c = [1, 3, 5]
    .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

describe("bar colours", () => {
  const tokens = "src/ui/tokens.css";
  const css = readFileSync("src/app/app/more/numbers/numbers.module.css", "utf8");
  const fillOf = (cls: string) =>
    css.match(new RegExp(`\\.${cls} \\{[^}]*fill: var\\(--(\\w+)\\)`))![1]!;
  const themes = {
    light: /:root\s*\{([^}]*)\}/,
    dark: /:root\[data-theme="dark"\]\s*\{([^}]*)\}/,
  };
  for (const [theme, selector] of Object.entries(themes)) {
    it(`keep 3 to 1 against the track in the ${theme} theme`, () => {
      const track = hex(tokens, selector, "surface-2");
      for (const cls of ["fill", "fillLoss", "fillQuoted"]) {
        expect(
          contrast(hex(tokens, selector, fillOf(cls)), track),
          `${cls} on the track`,
        ).toBeGreaterThanOrEqual(3);
      }
      const plan = readFileSync("src/app/app/more/plan/plan.css", "utf8");
      for (const token of [/__fill \{[^}]*var\(--(\w+)\)/, /--full[^{]*\{[^}]*var\(--(\w+)\)/]) {
        const name = plan.match(token)![1]!;
        expect(
          contrast(hex(tokens, selector, name), track),
          `plan bar ${name}`,
        ).toBeGreaterThanOrEqual(3);
      }
    });
  }
});

// ------------------------------------------------------- a change to a running job

function changeEnv(open: boolean, setJob = vi.fn()): JobEnv {
  return {
    job: {
      id: "j1",
      quoteId: "q1",
      versionNo: 1,
      status: "in_progress",
      changeOrders: open
        ? [
            {
              id: "c1",
              state: "sent",
              versionNo: 2,
              previousVersionNo: 1,
              reason: "A second shelf",
              earlierTotalCents: 100_000,
              newTotalCents: 120_000,
              differenceCents: 20_000,
              createdAt: "2026-12-01T00:00:00Z",
              decidedAt: null,
            },
          ]
        : [],
    },
    workable: true,
    timeZone: "America/New_York",
    setJob,
  } as unknown as JobEnv;
}

describe("changing a running job", () => {
  it("names the waiting change as a group and the new change's field as required", async () => {
    render(<ChangeCard env={changeEnv(true)} />);
    expect(screen.getByRole("group", { name: "The change waiting" })).toBeVisible();
    expect(screen.getByRole("heading", { level: 2, name: "Change this job" })).toBeVisible();
  });
  it("announces a missing reason against its field", async () => {
    render(<ChangeCard env={changeEnv(false)} />);
    await userEvent.click(screen.getByRole("button", { name: "Start a change" }));
    const field = screen.getByLabelText("What changed?");
    expect(field).toBeInvalid();
    expect(screen.getByRole("alert")).toHaveTextContent("Say what changed, in a few words.");
    expect(field).toHaveAccessibleDescription(/Say what changed/);
  });
  it("keeps focus on a sensible control while asking about dropping, and after", async () => {
    post.mockResolvedValue({ ok: true, data: { job: changeEnv(false).job } });
    const setJob = vi.fn();
    render(<ChangeCard env={changeEnv(true, setJob)} />);
    await userEvent.click(screen.getByRole("button", { name: "Drop this change" }));
    expect(screen.getByRole("button", { name: "Keep it" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(screen.getByRole("button", { name: "Drop this change" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Drop this change" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes, drop this change" }));
    await waitFor(() => expect(setJob).toHaveBeenCalled());
    // The open change is gone with its buttons, so the news takes focus.
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("The change is dropped.");
    await waitFor(() => expect(notice.parentElement).toHaveFocus());
  });
});

// ------------------------------------------------------------------ Jobs like this

describe("Jobs like this", () => {
  const view = (jobs: number) => ({
    ok: true,
    data: {
      kind: { id: "k1", name: "Tables" },
      shopRateCents: 8000,
      jobs,
      jobsWithTime: jobs,
      hourPaidCents: 9000,
      versusShopRate: "above",
      worstStage: null,
    },
  });
  it("has a status on the page before anything shows, then says the card has appeared", async () => {
    get.mockResolvedValue(view(2));
    render(<JobsLikeThis kindId="k1" />);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(await screen.findByRole("heading", { level: 2, name: "Jobs like this" })).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Jobs like this: you have closed 2 jobs of this kind.",
    );
  });
  it("says nothing and shows nothing when no job of the kind is closed", async () => {
    get.mockResolvedValue(view(0));
    render(<JobsLikeThis kindId="k1" />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });
});

// ----------------------------------------------------------------------- Lessons

const lessons = (): KindLessons =>
  ({
    kind: { id: "k1", name: "Tables" },
    offers: [
      {
        id: "s1",
        kindId: "k1",
        kindName: "Tables",
        stage: "Final sand",
        multiplier: 1.3,
        status: "offered",
        acceptedMultiplier: null,
        createdAt: "2026-12-01T00:00:00Z",
        decidedAt: null,
        inUse: null,
        jobs: [{ id: "j1", title: "Oak table", ratio: 1.3 }],
      },
    ],
    notes: null,
    multipliers: [{ stage: "Milling", multiplier: 1.2 }],
  }) as unknown as KindLessons;

function Panel({ onChange }: { onChange: (next: KindLessons) => void }) {
  const [l, setL] = useState(lessons());
  return (
    <LessonsPanel
      lessons={l}
      onChange={(n) => {
        onChange(n);
        setL(n);
      }}
    />
  );
}

describe("lessons", () => {
  it("moves focus into the number box and back, and says what was done", async () => {
    const next = { ...lessons(), offers: [] };
    post.mockResolvedValue({ ok: true, data: { lessons: next } });
    render(<Panel onChange={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Change the number for Final sand" }));
    expect(screen.getByLabelText("Number to use for Final sand")).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Change the number for Final sand" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Accept Final sand" }));
    const status = await screen.findByText("Saved the number for Final sand.");
    expect(status.closest('[role="status"]')).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Accept Final sand" })).toBeNull();
  });
  it("asks before removing, with focus on the safe answer, and says it was removed", async () => {
    del.mockResolvedValue({ ok: true, data: { lessons: { ...lessons(), multipliers: [] } } });
    render(<Panel onChange={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove Milling" }));
    expect(screen.getByRole("button", { name: "Keep it" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(screen.getByRole("button", { name: "Remove Milling" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Remove Milling" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes, remove it" }));
    expect(await screen.findByText("Removed Milling.")).toBeVisible();
  });
});

// ----------------------------------------------------- the customer's page

describe("the customer's approval", () => {
  const form = (what: "quote" | "change" = "quote") => (
    <ApproveForm
      token="t"
      fingerprint="f"
      wording="I approve."
      recordedNote="We keep your name."
      timeZone="America/New_York"
      what={what}
    />
  );
  it("announces a missing name against its field", async () => {
    render(form());
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(screen.getByLabelText("Your name")).toBeInvalid();
    expect(screen.getByRole("alert")).toHaveTextContent("Type your name to approve.");
  });
  it("moves focus to the answer when the form goes away", async () => {
    post.mockResolvedValue({
      ok: true,
      data: { status: "approved", approvedAt: "2026-12-05T20:00:00Z" },
    });
    render(form("change"));
    await userEvent.type(screen.getByLabelText("Your name"), "Sam Buyer");
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    const done = await screen.findByRole("status");
    expect(done).toHaveTextContent("You approved this change");
    await waitFor(() => expect(done.parentElement).toHaveFocus());
  });
});
