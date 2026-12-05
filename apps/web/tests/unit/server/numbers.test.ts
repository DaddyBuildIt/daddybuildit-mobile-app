// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as numbersRoute } from "@/app/api/v1/numbers/route";
import { POST as addKind } from "@/app/api/v1/job-types/route";
import { POST as startJobRoute } from "@/app/api/v1/jobs/route";
import { POST as startChangeRoute } from "@/app/api/v1/jobs/[id]/change-orders/route";
import { POST as dropChangeRoute } from "@/app/api/v1/jobs/[id]/change-orders/[changeId]/drop/route";
import { POST as closeOutRoute } from "@/app/api/v1/jobs/[id]/close-out/route";
import { POST as depositRoute } from "@/app/api/v1/jobs/[id]/deposit/route";
import { POST as addExpenseRoute } from "@/app/api/v1/jobs/[id]/expenses/route";
import { POST as statusRoute } from "@/app/api/v1/jobs/[id]/status/route";
import { POST as timeRoute } from "@/app/api/v1/jobs/[id]/time-entries/route";
import { PUT as putDraft } from "@/app/api/v1/quotes/[id]/draft/route";
import { POST as closeRoute } from "@/app/api/v1/quotes/[id]/close/route";
import { POST as sendRoute } from "@/app/api/v1/quotes/[id]/send/route";
import { POST as addQuote } from "@/app/api/v1/quotes/route";
import { PUT as putRate } from "@/app/api/v1/shop-rate/route";
import { POST as shops } from "@/app/api/v1/shops/route";
import { MemoryRateLimiter, setRateLimiterForTests } from "@/server/rate-limit";
import { call, signIn, startServer, stopServer } from "./harness";

let db: DbConnection;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as any;
const ctx = (id: string) => ({ id });
let keyCount = 0;
const key = () => ({ "idempotency-key": `numbers-key-${++keyCount}-${Date.now()}` });
const newId = () => crypto.randomUUID();

const RATE = {
  overheadLines: [{ id: "overhead", name: "Overhead", monthlyCents: 110_000 }],
  payWantedYearCents: 5_500_000,
  weeksPerYear: 48,
  hoursPerWeek: 40,
  billablePercent: 50,
};

async function newShop(email: string, shopName: string, withRate = true) {
  const token = await signIn(db, email);
  const res = await call(shops, "/api/v1/shops", {
    token,
    body: { shopName, yourName: "Demo Person", timeZone: "America/New_York" },
  });
  expect(res.status).toBe(201);
  if (withRate) {
    const rate = await call(putRate, "/api/v1/shop-rate", { method: "PUT", token, body: RATE });
    expect(rate.status).toBe(200);
  }
  return token;
}

beforeAll(async () => {
  db = await startServer();
});
afterAll(async () => {
  await stopServer(db);
});
beforeEach(() => setRateLimiterForTests(new MemoryRateLimiter()));

const worked = (title: string, patch: Record<string, unknown> = {}) => ({
  title,
  customerId: null,
  jobTypeId: null,
  materials: [
    {
      id: "m1",
      name: "Walnut",
      quantity: 10,
      unit: "board_foot",
      unitCostCents: 1200,
      wastePercent: 10,
    },
  ],
  labour: [
    { id: "l1", stage: "Design", minutes: 60 },
    { id: "l2", stage: "Milling", minutes: 150 },
  ],
  extras: [{ id: "e1", name: "Delivery", amountCents: 5000 }],
  marginPercent: 30,
  finalRounding: "none",
  depositPercent: 50,
  customerLines: [{ description: "A walnut dining table", quantity: 1, unit: "table" }],
  expectedPriceCents: 61520,
  ...patch,
});

async function kindWith(token: string, name: string): Promise<string> {
  const res = await call(addKind, "/api/v1/job-types", {
    token,
    body: { name, stages: ["Design", "Milling"] },
  });
  expect(res.status).toBe(201);
  return (await json(res)).jobType.id;
}

/** A quote that was sent. Its price is 61520. */
async function sentQuote(token: string, title: string, kindId: string | null): Promise<string> {
  const made = await call(addQuote, "/api/v1/quotes", { token, body: { title } });
  expect(made.status).toBe(201);
  const id = (await json(made)).quote.id as string;
  const saved = await call(putDraft, `/api/v1/quotes/${id}/draft`, {
    method: "PUT",
    token,
    params: ctx(id),
    body: worked(title, { jobTypeId: kindId }),
  });
  expect(saved.status).toBe(200);
  const fp = (
    await db.query<{ fingerprint: string }>(
      "select fingerprint from app.quote_versions where quote_id = $1 order by version_no desc limit 1",
      [id],
    )
  ).rows[0]!.fingerprint;
  const sent = await call(sendRoute, `/api/v1/quotes/${id}/send`, {
    token,
    params: ctx(id),
    body: { fingerprint: fp },
    headers: key(),
  });
  expect(sent.status).toBe(201);
  return id;
}

const settle = async (token: string, quoteId: string, outcome: string) =>
  expect(
    (
      await call(closeRoute, `/api/v1/quotes/${quoteId}/close`, {
        token,
        params: ctx(quoteId),
        body: { outcome },
      })
    ).status,
  ).toBe(200);

async function startJob(token: string, quoteId: string): Promise<string> {
  const res = await call(startJobRoute, "/api/v1/jobs", {
    token,
    body: { quoteId },
    headers: key(),
  });
  expect(res.status).toBe(201);
  return (await json(res)).job.id;
}

async function logTime(token: string, jobId: string, stage: string, minutes: number) {
  const clientId = newId();
  const res = await call(timeRoute, `/api/v1/jobs/${jobId}/time-entries`, {
    token,
    params: ctx(jobId),
    body: { clientId, stage, minutes },
    headers: { "idempotency-key": clientId },
  });
  expect(res.status).toBe(201);
}

async function spend(
  token: string,
  jobId: string,
  kind: "material" | "extra",
  amountCents: number,
) {
  const res = await call(addExpenseRoute, `/api/v1/jobs/${jobId}/expenses`, {
    token,
    params: ctx(jobId),
    body: { kind, name: "Something for the job", amountCents, spentOn: "2026-12-01" },
    headers: key(),
  });
  expect(res.status).toBe(201);
}

/** Approved by hand, started, worked, done and closed out. Returns the job id. */
async function closedJob(
  token: string,
  title: string,
  kindId: string | null,
  time: Record<string, number>,
  spent: { material?: number; extra?: number },
): Promise<{ jobId: string; quoteId: string }> {
  const quoteId = await sentQuote(token, title, kindId);
  await settle(token, quoteId, "approved");
  const jobId = await startJob(token, quoteId);
  for (const [stage, minutes] of Object.entries(time)) await logTime(token, jobId, stage, minutes);
  if (spent.material) await spend(token, jobId, "material", spent.material);
  if (spent.extra) await spend(token, jobId, "extra", spent.extra);
  const done = await call(statusRoute, `/api/v1/jobs/${jobId}/status`, {
    token,
    params: ctx(jobId),
    body: { status: "done" },
  });
  expect(done.status).toBe(200);
  const closed = await call(closeOutRoute, `/api/v1/jobs/${jobId}/close-out`, {
    token,
    params: ctx(jobId),
    body: {},
    headers: key(),
  });
  expect(closed.status).toBe(201);
  return { jobId, quoteId };
}

const numbers = async (token: string, period?: string) => {
  const res = await call(numbersRoute, `/api/v1/numbers${period ? `?period=${period}` : ""}`, {
    token,
  });
  expect(res.status).toBe(200);
  return json(res);
};

describe("GET /api/v1/numbers", () => {
  it("needs a signed-in shop and a known period", async () => {
    expect((await call(numbersRoute, "/api/v1/numbers")).status).toBe(401);
    const token = await newShop("period.numbers@example.com", "Period Numbers Shop");
    const res = await call(numbersRoute, "/api/v1/numbers?period=week", { token });
    expect(res.status).toBe(400);
    expect((await json(res)).error.code).toBeTruthy();
    // The default is the last 90 days.
    expect((await numbers(token)).period).toBe("90d");
  });

  it("gives an empty shop a calm, empty answer", async () => {
    const token = await newShop("empty.numbers@example.com", "Empty Numbers Shop", false);
    const n = await numbers(token);
    expect(n.shopRateCents).toBeNull();
    expect(n.closedJobs).toMatchObject({
      jobs: 0,
      jobsWithTime: 0,
      totalPriceCents: 0,
      totalHours: 0,
      hourPaidCents: null,
      hoursVsQuotedPercent: null,
      byKind: [],
      byStage: [],
      worstStage: null,
      byMonth: [],
    });
    expect(n.quotes).toMatchObject({
      waiting: 0,
      won: 0,
      lost: 0,
      cancelled: 0,
      winRatePercent: null,
      medianDaysToYes: null,
      byKind: [],
    });
    expect(n.followUps).toEqual({
      count: 0,
      valueCents: 0,
      quotes: [],
      changes: [],
      changesDifferenceCents: 0,
    });
    expect(n.workBooked).toEqual({
      bookedMinutes: 0,
      bookedHours: 0,
      paceHoursPerWeek: 0,
      weeksBooked: null,
      moneyToComeCents: 0,
      finishedJobs: 0,
      finishedMoneyToComeCents: 0,
    });
    expect(n.shopRateCheck).toEqual({ state: "no_rate" });
  });

  describe("a shop with closed jobs, quotes in each state and an open job", () => {
    let a: string;
    let b: string;
    let tableId: string;
    let shelfId: string;
    let first: { jobId: string; quoteId: string };

    beforeAll(async () => {
      a = await newShop("alder.numbers@example.com", "Alder Numbers Shop");
      b = await newShop("birch.numbers@example.com", "Birch Numbers Shop");
      tableId = await kindWith(a, "Dining table");
      shelfId = await kindWith(a, "Bookshelf");
      // Quoted: Design 60, Milling 150 on each. Price 61,520.
      // 1: Design 90, Milling 100, materials 30,000, extras 2,000: (61,520 - 32,000) x 60 / 190 = 9,322.
      first = await closedJob(
        a,
        "Table one",
        tableId,
        { Design: 90, Milling: 100 },
        { material: 30_000, extra: 2_000 },
      );
      // 2: Design 60, Milling 195, materials 4,500: 57,020 x 60 / 255 = 13,416.
      await closedJob(a, "Shelf two", shelfId, { Design: 60, Milling: 195 }, { material: 4_500 });
      // 3: Design 60, Milling 150, materials 90,000: lost money: -28,480 x 60 / 210 = -8,137.
      await closedJob(
        a,
        "Table three",
        tableId,
        { Design: 60, Milling: 150 },
        { material: 90_000 },
      );
      // Quotes: one waiting, one declined, one cancelled, one still a draft.
      await sentQuote(a, "Waiting quote", shelfId);
      await settle(a, await sentQuote(a, "Declined quote", tableId), "declined");
      await settle(a, await sentQuote(a, "Cancelled quote", null), "cancelled");
      await call(addQuote, "/api/v1/quotes", { token: a, body: { title: "Only a draft" } });
      // An approved quote with no job yet (210 minutes quoted), and an open job with 100 logged.
      await settle(a, await sentQuote(a, "Approved, no job", shelfId), "approved");
      const open = await sentQuote(a, "Open job", tableId);
      await settle(a, open, "approved");
      const openJob = await startJob(a, open);
      await logTime(a, openJob, "Design", 100);
      const dep = await call(depositRoute, `/api/v1/jobs/${openJob}/deposit`, {
        token: a,
        params: ctx(openJob),
        body: { received: true },
      });
      expect(dep.status).toBe(200);
      // Shop B has one small closed job of its own.
      await closedJob(b, "Birch table", null, { Design: 60, Milling: 150 }, { material: 1_000 });
    });

    it("works the closed-job figures to the cent from the close-outs", async () => {
      const { closedJobs: c } = await numbers(a);
      // Price 3 x 61,520 = 184,560. Cost 32,000 + 4,500 + 90,000 = 126,500.
      // Time 190 + 255 + 210 = 655 minutes = 10.92 hours (10.9167).
      // (184,560 - 126,500) x 60 / 655 = 5,318.47 -> 5,318.
      expect(c).toMatchObject({
        jobs: 3,
        jobsWithTime: 3,
        totalPriceCents: 184_560,
        totalCostCents: 126_500,
        totalHours: 10.92,
        hourPaidCents: 5_318,
      });
      // Quoted 3 x 210 = 630 minutes: 655 against 630 is 25 / 630 = 3.97% -> 4% over.
      expect(c.hoursVsQuotedPercent).toBe(4);
      // It agrees with the single job the close-out screen showed.
      const one = await db.query<{ profit_per_hour_cents: string }>(
        "select profit_per_hour_cents from app.closeouts where job_id = $1",
        [first.jobId],
      );
      expect(Number(one.rows[0]!.profit_per_hour_cents)).toBe(9_322);
    });

    it("ranks kinds of work and marks the one below the shop rate", async () => {
      const { closedJobs: c, shopRateCents } = await numbers(a);
      expect(shopRateCents).toBe(7_104); // 6,820,000 / 960 hours
      // Bookshelf: 13,416 an hour, above. Dining table: jobs 1 and 3: price 123,040, cost 122,000,
      // 400 minutes: 1,040 x 60 / 400 = 156 an hour, below.
      expect(
        c.byKind.map((k: Record<string, unknown>) => [
          k.kindName,
          k.jobs,
          k.hourPaidCents,
          k.versusShopRate,
        ]),
      ).toEqual([
        ["Bookshelf", 1, 13_416, "above"],
        ["Dining table", 2, 156, "below"],
      ]);
    });

    it("works the stages and names the one that ran over most", async () => {
      const { closedJobs: c } = await numbers(a);
      // Design: quoted 180, actual 210 (+30, 17%). Milling: quoted 450, actual 445 (-5, -1%).
      expect(c.byStage).toEqual([
        {
          stage: "Design",
          jobs: 3,
          quotedMinutes: 180,
          actualMinutes: 210,
          differenceMinutes: 30,
          percentOver: 17,
        },
        {
          stage: "Milling",
          jobs: 3,
          quotedMinutes: 450,
          actualMinutes: 445,
          differenceMinutes: -5,
          percentOver: -1,
        },
      ]);
      expect(c.worstStage.stage).toBe("Design");
    });

    it("counts how quotes ended", async () => {
      const { quotes: q } = await numbers(a);
      // Won: 3 closed-job quotes, the approved one with no job and the open job = 5.
      // Lost 1 (declined), waiting 1 (61,520), cancelled 1. The draft is not counted.
      expect(q).toMatchObject({
        won: 5,
        lost: 1,
        waiting: 1,
        cancelled: 1,
        waitingValueCents: 61_520,
        wonValueCents: 5 * 61_520,
        winRatePercent: 83, // 5 / 6
        // Marked by hand the same day, so the time stood in is the change itself.
        medianDaysToYes: 0,
      });
      const names = q.byKind.map((k: { kindName: string | null }) => k.kindName);
      expect(names).toContain("Dining table");
      expect(names).toContain(null);
    });

    it("uses the customer's own approval time for days to a yes", async () => {
      // Two quotes the customer approved: 3 and 9 days after they were sent.
      const token = await newShop("days.numbers@example.com", "Days Numbers Shop");
      for (const [title, days] of [
        ["Quick yes", 3],
        ["Slow yes", 9],
      ] as const) {
        const id = await sentQuote(token, title, null);
        const v = (
          await db.query<{ id: string; fingerprint: string }>(
            "select id, fingerprint from app.quote_versions where quote_id = $1",
            [id],
          )
        ).rows[0]!;
        await db.query(
          `insert into app.approvals (org_id, quote_version_id, typed_name, approved_at, consent_wording, fingerprint)
           select q.org_id, v.id, 'Demo Customer', v.sent_at + make_interval(days => $2::int),
                  'I approve this quote.', v.fingerprint
             from app.quote_versions v join app.quotes q on q.id = v.quote_id where v.id = $1`,
          [v.id, days],
        );
        await db.query("update app.quotes set status = 'approved' where id = $1", [id]);
      }
      const q = (await numbers(token)).quotes;
      expect(q.won).toBe(2);
      expect(q.medianDaysToYes).toBe(6); // the middle of 3 and 9
    });

    it("works what is booked", async () => {
      const { workBooked: w } = await numbers(a);
      // Open job: 210 quoted, 100 logged: 110 left. Approved with no job: 210. Booked 320 minutes = 5.33 hours.
      // All the time was logged this week: 190 + 255 + 210 + 100 = 755 minutes over 4 weeks
      // = 188.75 minutes a week = 3.15 hours a week. 320 / 188.75 = 1.7 weeks.
      // Money: 61,520 less the 30,760 deposit marked received.
      expect(w).toEqual({
        bookedMinutes: 320,
        bookedHours: 5.33,
        paceHoursPerWeek: 3.15,
        weeksBooked: 1.7,
        moneyToComeCents: 30_760,
        finishedJobs: 0,
        finishedMoneyToComeCents: 0,
      });
    });

    it("says the rate check needs more weeks while time is only logged this week", async () => {
      const { shopRateCheck: r } = await numbers(a);
      expect(r).toMatchObject({
        state: "not_enough",
        weeksWithTime: 1,
        weeksNeeded: 4,
        assumedPaidHoursPerWeek: 20,
      });
    });

    it("limits closed jobs and finished quotes to the period, and sorts months in the shop's time zone", async () => {
      // Move job 1's close-out to 03:30 UTC on 1 March 2025: still 28 February in New York.
      await db.query(
        "update app.closeouts set closed_at = '2025-03-01T03:30:00Z' where job_id = $1",
        [first.jobId],
      );
      const all = (await numbers(a, "all")).closedJobs;
      expect(all.jobs).toBe(3);
      expect(all.byMonth[0]).toMatchObject({ month: "2025-02", jobs: 1, hourPaidCents: 9_322 });
      const recent = (await numbers(a, "90d")).closedJobs;
      expect(recent.jobs).toBe(2);
      // Job 1 is out: (123,040 - 94,500) x 60 / 465 = 3,682.6 -> 3,683.
      expect(recent.hourPaidCents).toBe(3_683);
      expect((await numbers(a, "year")).closedJobs.jobs).toBe(2);
      // The quote still waiting shows whatever its age.
      expect((await numbers(a, "90d")).quotes.waiting).toBe(1);
    });

    it("never shows one shop another shop's numbers", async () => {
      const mine = await numbers(b, "all");
      // Birch has one job: (61,520 - 1,000) x 60 / 210 = 17,291.4 -> 17,291.
      expect(mine.closedJobs).toMatchObject({
        jobs: 1,
        hourPaidCents: 17_291,
        totalPriceCents: 61_520,
      });
      expect(mine.closedJobs.byKind.map((k: { kindName: string | null }) => k.kindName)).toEqual([
        null,
      ]);
      expect(mine.quotes).toMatchObject({ won: 1, lost: 0, waiting: 0 });
      expect(mine.workBooked.bookedMinutes).toBe(0);
      expect(JSON.stringify(mine)).not.toContain("Dining table");
      const theirs = await numbers(a, "all");
      expect(theirs.closedJobs.jobs).toBe(3);
    });
  });

  it("checks the shop rate against hours really logged", async () => {
    const token = await newShop("rate.numbers@example.com", "Rate Numbers Shop");
    const quoteId = await sentQuote(token, "Slow job", null);
    await settle(token, quoteId, "approved");
    const jobId = await startJob(token, quoteId);
    const add = (weeksAgo: number) =>
      db.query(
        `insert into app.time_entries (org_id, job_id, stage, started_at, minutes)
         select org_id, id, 'Milling', now() - make_interval(days => $2::int), 600
           from app.jobs where id = $1`,
        [jobId, weeksAgo * 7 + 1],
      );
    // Three weeks with time (weeks 1 to 3 back; the first week back is 8 to 14 days ago).
    for (const w of [0, 1, 2]) await add(w);
    expect((await numbers(token)).shopRateCheck).toMatchObject({
      state: "not_enough",
      weeksWithTime: 3,
    });
    await add(3);
    // 4 x 600 = 2,400 minutes over 8 weeks = 5 hours a week of 40: 12.5% billable.
    // 48 x 40 x 12.5% = 240 hours: 6,820,000 / 240 = 28,417 an hour. The stored rate stays 7,104.
    const check = (await numbers(token)).shopRateCheck;
    expect(check).toMatchObject({
      state: "ok",
      assumedPaidHoursPerWeek: 20,
      loggedPaidHoursPerWeek: 5,
      billablePercentAtLoggedHours: 12.5,
      rateAtLoggedHoursCents: 28_417,
      currentRateCents: 7_104,
    });
    const stored = await db.query<{ rate_cents: string }>(
      "select rate_cents from app.rate_settings where is_current and org_id = (select org_id from app.jobs where id = $1)",
      [jobId],
    );
    expect(Number(stored.rows[0]!.rate_cents)).toBe(7_104);
  });
});

describe("a change to a job (a change order) and the shop's numbers", () => {
  const quotes = async (token: string) => (await numbers(token, "all")).quotes;

  /** Starts a change on the job; answers the change's id. */
  async function startChange(token: string, jobId: string): Promise<string> {
    const res = await call(startChangeRoute, `/api/v1/jobs/${jobId}/change-orders`, {
      token,
      params: ctx(jobId),
      body: { reason: "Customer added a bench to match" },
      headers: key(),
    });
    expect(res.status).toBe(201);
    return (await json(res)).changeOrder.id;
  }

  /** Saves the change's draft with one more extra, then sends it. Answers the new price. */
  async function sendDearer(token: string, quoteId: string, extraCents: number): Promise<number> {
    const save = (expectedPriceCents: number) =>
      call(putDraft, `/api/v1/quotes/${quoteId}/draft`, {
        method: "PUT",
        token,
        params: ctx(quoteId),
        body: {
          ...worked("Table that changes"),
          extras: [
            { id: "e1", name: "Delivery", amountCents: 5000 },
            { id: "e2", name: "Bench", amountCents: extraCents },
          ],
          expectedPriceCents,
        },
      });
    let saved = await save(1);
    expect(saved.status).toBe(409);
    const price = (await json(saved)).current.priceCents as number;
    saved = await save(price);
    expect(saved.status).toBe(200);
    const fp = (
      await db.query<{ fingerprint: string }>(
        "select fingerprint from app.quote_versions where quote_id = $1 order by version_no desc limit 1",
        [quoteId],
      )
    ).rows[0]!.fingerprint;
    const sent = await call(sendRoute, `/api/v1/quotes/${quoteId}/send`, {
      token,
      params: ctx(quoteId),
      body: { fingerprint: fp },
      headers: key(),
    });
    expect(sent.status).toBe(201);
    return price;
  }

  it("keeps a quote with a job won, at the job's own price, while a change is written, sent, dropped or approved", async () => {
    const token = await newShop("elm.numbers@example.com", "Elm Numbers Shop");
    const quoteId = await sentQuote(token, "Table that changes", null);
    await settle(token, quoteId, "approved");
    const jobId = await startJob(token, quoteId);
    const won = { won: 1, lost: 0, waiting: 0, waitingValueCents: 0, wonValueCents: 61_520 };
    expect(await quotes(token)).toMatchObject(won);
    const daysToYes = (await quotes(token)).medianDaysToYes;

    // Being written: the quote itself is a draft again, but the work is still won.
    const first = await startChange(token, jobId);
    expect(await quotes(token)).toMatchObject(won);

    // Sent and waiting for the customer: still won, and nothing is "waiting" twice.
    const dearer = await sendDearer(token, quoteId, 20_000);
    expect(dearer).toBeGreaterThan(61_520);
    expect(await quotes(token)).toMatchObject(won);

    // Dropped: the dropped version's price never counts.
    const dropped = await call(
      dropChangeRoute,
      `/api/v1/jobs/${jobId}/change-orders/${first}/drop`,
      { token, params: { id: jobId, changeId: first }, body: {}, headers: key() },
    );
    expect(dropped.status).toBe(200);
    expect(await quotes(token)).toMatchObject(won);

    // A second change, approved in person: the job moves, and so does the won value.
    await startChange(token, jobId);
    const agreed = await sendDearer(token, quoteId, 30_000);
    await settle(token, quoteId, "approved");
    expect(await quotes(token)).toMatchObject({ ...won, wonValueCents: agreed });
    // The first yes is still the first yes.
    expect((await quotes(token)).medianDaysToYes).toBe(daysToYes);
    // Work booked reads the job's own version too.
    expect((await numbers(token, "all")).workBooked.moneyToComeCents).toBe(agreed);
  });
});
