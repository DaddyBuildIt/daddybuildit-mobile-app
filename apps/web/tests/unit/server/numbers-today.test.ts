// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as todayRoute } from "@/app/api/v1/numbers/today/route";
import { GET as numbersRoute } from "@/app/api/v1/numbers/route";
import { GET as historyRoute } from "@/app/api/v1/customers/[id]/history/route";
import { POST as addCustomer } from "@/app/api/v1/customers/route";
import { POST as startJobRoute } from "@/app/api/v1/jobs/route";
import { POST as startChangeRoute } from "@/app/api/v1/jobs/[id]/change-orders/route";
import { POST as closeOutRoute } from "@/app/api/v1/jobs/[id]/close-out/route";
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

/** A quote that was sent. Its price is 61520. */
async function sentQuote(
  token: string,
  title: string,
  kindId: string | null,
  customerId: string | null = null,
): Promise<string> {
  const made = await call(addQuote, "/api/v1/quotes", { token, body: { title } });
  expect(made.status).toBe(201);
  const id = (await json(made)).quote.id as string;
  const saved = await call(putDraft, `/api/v1/quotes/${id}/draft`, {
    method: "PUT",
    token,
    params: ctx(id),
    body: worked(title, { jobTypeId: kindId, customerId }),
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
  customerId: string | null = null,
): Promise<{ jobId: string; quoteId: string }> {
  const quoteId = await sentQuote(token, title, kindId, customerId);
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

const today = async (token: string) => {
  const res = await call(todayRoute, "/api/v1/numbers/today", { token });
  expect(res.status).toBe(200);
  return json(res);
};

const numbers = async (token: string) => {
  const res = await call(numbersRoute, "/api/v1/numbers", { token });
  expect(res.status).toBe(200);
  return json(res);
};

/**
 * Moves the sent time of a quote's versions back by this many days. A sent version
 * can never be changed by the app, so the test steps the freezing trigger aside
 * for this one change, as the administrator, and puts it back.
 */
async function sentDaysAgo(quoteId: string, days: number) {
  await db.query("alter table app.quote_versions disable trigger quote_versions_frozen");
  try {
    await db.query(
      "update app.quote_versions set sent_at = now() - make_interval(days => $2::int) where quote_id = $1",
      [quoteId, days],
    );
  } finally {
    await db.query("alter table app.quote_versions enable trigger quote_versions_frozen");
  }
}

async function newCustomer(token: string, name: string): Promise<string> {
  const res = await call(addCustomer, "/api/v1/customers", { token, body: { name } });
  expect(res.status).toBe(201);
  return (await json(res)).customer.id;
}

const history = (token: string, id: string) =>
  call(historyRoute, `/api/v1/customers/${id}/history`, { token, params: ctx(id) });

describe("GET /api/v1/numbers/today", () => {
  it("needs a signed-in shop", async () => {
    expect((await call(todayRoute, "/api/v1/numbers/today")).status).toBe(401);
  });

  it("gives an empty shop a calm, empty answer", async () => {
    const token = await newShop("empty.today@example.com", "Empty Today Shop", false);
    expect(await today(token)).toEqual({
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

  describe("a shop with time, waiting quotes, a finished job and closed jobs", () => {
    let a: string;
    let b: string;
    let finishedJob: string;
    let oldQuote: string;
    let middleQuote: string;

    beforeAll(async () => {
      a = await newShop("alder.today@example.com", "Alder Today Shop");
      b = await newShop("birch.today@example.com", "Birch Today Shop");
      // Two closed jobs: 190 and 255 minutes.
      // (61,520 - 32,000) + (61,520 - 4,500) = 86,540 profit: 86,540 x 60 / 445 = 11,668 an hour.
      await closedJob(
        a,
        "Table one",
        null,
        { Design: 90, Milling: 100 },
        { material: 30_000, extra: 2_000 },
      );
      await closedJob(a, "Shelf two", null, { Design: 60, Milling: 195 }, { material: 4_500 });
      // Three waiting quotes of 61,520: sent 9 days ago, 6 days ago and now.
      oldQuote = await sentQuote(a, "Nine days old", null);
      middleQuote = await sentQuote(a, "Six days old", null);
      await sentQuote(a, "Fresh quote", null);
      await sentDaysAgo(oldQuote, 9);
      await sentDaysAgo(middleQuote, 6);
      // A job that is done but not closed out, with 60 minutes logged.
      const q = await sentQuote(a, "Done, not closed", null);
      await settle(a, q, "approved");
      finishedJob = await startJob(a, q);
      await logTime(a, finishedJob, "Design", 60);
      const done = await call(statusRoute, `/api/v1/jobs/${finishedJob}/status`, {
        token: a,
        params: ctx(finishedJob),
        body: { status: "done" },
      });
      expect(done.status).toBe(200);
      // Time logged 10 days ago does not count toward this week.
      await db.query(
        `insert into app.time_entries (org_id, job_id, stage, started_at, minutes)
         select org_id, id, 'Milling', now() - make_interval(days => 10), 600
           from app.jobs where id = $1`,
        [finishedJob],
      );
      // Shop B has its own small week.
      const bq = await sentQuote(b, "Birch waiting", null);
      await sentDaysAgo(bq, 20);
      await closedJob(b, "Birch table", null, { Design: 30 }, {});
    });

    it("works every figure to the cent", async () => {
      const t = await today(a);
      // 190 + 255 + 60 = 505 minutes this week = 8.42 hours (8.4167); the 600 from 10 days ago is left out.
      expect(t.minutesLogged).toBe(505);
      expect(t.hoursLogged).toBe(8.42);
      // Three waiting quotes of 61,520.
      expect(t.waiting).toEqual({ count: 3, valueCents: 184_560 });
      // Only the 9 and 6 day old ones are more than 5 days old.
      expect(t.followUps).toEqual({ count: 2, valueCents: 123_040 });
      expect(t.finished).toEqual({ count: 1, firstJobId: finishedJob });
      // The shop rate is 7,104 an hour; the two closed jobs paid 11,668, above it.
      expect(t.hourPaid).toEqual({
        jobs: 2,
        hourPaidCents: 11_668,
        versusShopRate: "above",
        shopRateCents: 7_104,
      });
    });

    it("agrees with the numbers screen", async () => {
      const t = await today(a);
      const n = await numbers(a);
      expect(t.hourPaid.hourPaidCents).toBe(n.closedJobs.hourPaidCents);
      expect(t.waiting.count).toBe(n.quotes.waiting);
      expect(t.waiting.valueCents).toBe(n.quotes.waitingValueCents);
      expect(t.followUps.count).toBe(n.followUps.count);
    });

    it("lists the quotes to follow up oldest first, with the days waiting", async () => {
      const { followUps } = await numbers(a);
      expect(followUps.count).toBe(2);
      expect(followUps.valueCents).toBe(123_040);
      expect(followUps.quotes).toEqual([
        {
          id: oldQuote,
          title: "Nine days old",
          customerName: null,
          priceCents: 61_520,
          daysWaiting: 9,
          opened: false,
          timesOpened: 0,
          daysSinceOpened: null,
        },
        {
          id: middleQuote,
          title: "Six days old",
          customerName: null,
          priceCents: 61_520,
          daysWaiting: 6,
          opened: false,
          timesOpened: 0,
          daysSinceOpened: null,
        },
      ]);
    });

    it("counts a finished job's money on its own line, not in money to come", async () => {
      const { workBooked: w } = await numbers(a);
      // The finished job is 61,520 with no deposit marked received.
      expect(w.finishedJobs).toBe(1);
      expect(w.finishedMoneyToComeCents).toBe(61_520);
      expect(w.moneyToComeCents).toBe(0);
    });

    it("never mixes in another shop's quotes, jobs or time", async () => {
      const t = await today(b);
      expect(t.minutesLogged).toBe(30);
      expect(t.waiting.count).toBe(1);
      expect(t.followUps).toEqual({ count: 1, valueCents: 61_520 });
      expect(t.finished.count).toBe(0);
      expect(t.hourPaid.jobs).toBe(1);
      expect(JSON.stringify(t)).not.toContain(finishedJob);
      const n = await numbers(b);
      expect(JSON.stringify(n.followUps)).not.toContain("Nine days old");
      expect(n.workBooked.finishedJobs).toBe(0);
    });
  });
});

describe("GET /api/v1/customers/[id]/history", () => {
  let a: string;
  let b: string;
  let maple: string;
  let alone: string;
  let jobOne: string;
  let quoteWaiting: string;

  beforeAll(async () => {
    a = await newShop("alder.history@example.com", "Alder History Shop");
    b = await newShop("birch.history@example.com", "Birch History Shop");
    maple = await newCustomer(a, "Maple Street Dental");
    alone = await newCustomer(a, "No Work Yet");
    // Two closed jobs for Maple: 190 and 255 minutes, 11,668 an hour together. Billed 2 x 61,520.
    jobOne = (
      await closedJob(
        a,
        "Reception desk",
        null,
        { Design: 90, Milling: 100 },
        { material: 30_000, extra: 2_000 },
        maple,
      )
    ).jobId;
    await closedJob(
      a,
      "Waiting room shelf",
      null,
      { Design: 60, Milling: 195 },
      { material: 4_500 },
      maple,
    );
    // One quote they said no to, one still waiting, one cancelled, a draft that is never shown,
    // and a quote for someone else.
    await settle(a, await sentQuote(a, "Too dear", null, maple), "declined");
    quoteWaiting = await sentQuote(a, "Coat rack", null, maple);
    await settle(a, await sentQuote(a, "Changed our minds", null, maple), "cancelled");
    const draft = await call(addQuote, "/api/v1/quotes", {
      token: a,
      body: { title: "Just a draft" },
    });
    await db.query("update app.quotes set customer_id = $2 where id = $1", [
      (await json(draft)).quote.id,
      maple,
    ]);
    await sentQuote(a, "Someone else's quote", null, alone);
  });

  it("needs a signed-in shop and a real id", async () => {
    const res = await call(historyRoute, `/api/v1/customers/${maple}/history`, {
      params: ctx(maple),
    });
    expect(res.status).toBe(401);
    expect((await history(a, "not-an-id")).status).toBe(404);
  });

  it("works the history to the cent, the same way as the numbers screen", async () => {
    const res = await history(a, maple);
    expect(res.status).toBe(200);
    const { customer, history: h } = await json(res);
    expect(customer).toEqual({ id: maple, name: "Maple Street Dental" });
    // Quotes: two won (the closed jobs), one lost (declined), one waiting, one cancelled. The draft is left out.
    expect([h.won, h.lost, h.waiting, h.cancelled]).toEqual([2, 1, 1, 1]);
    expect(h.quotes).toHaveLength(5);
    expect(h.quotes.map((q: { title: string }) => q.title)).not.toContain("Just a draft");
    expect(h.quotes.find((q: { id: string }) => q.id === quoteWaiting)).toMatchObject({
      outcome: "waiting",
      priceCents: 61_520,
    });
    // Billed 123,040. Cost 36,500, time 445 minutes (7.42 hours): 86,540 x 60 / 445 = 11,668.
    expect(h.totalBilledCents).toBe(123_040);
    expect(h.totalHours).toBe(7.42);
    expect(h.hourPaidCents).toBe(11_668);
    expect(h.versusShopRate).toBe("above");
    // Each job on its own: (61,520 - 32,000) x 60 / 190 = 9,322 and 57,020 x 60 / 255 = 13,416.
    expect(
      h.jobs.map((j: { title: string; billedCents: number; hourPaidCents: number }) => [
        j.title,
        j.billedCents,
        j.hourPaidCents,
      ]),
    ).toEqual([
      ["Waiting room shelf", 61_520, 13_416],
      ["Reception desk", 61_520, 9_322],
    ]);
    const closeout = await db.query<{ profit_per_hour_cents: string }>(
      "select profit_per_hour_cents from app.closeouts where job_id = $1",
      [jobOne],
    );
    expect(Number(closeout.rows[0]!.profit_per_hour_cents)).toBe(9_322);
  });

  it("gives a customer with no closed work an empty job list", async () => {
    const { history: h } = await json(await history(a, alone));
    expect(h).toMatchObject({
      won: 0,
      lost: 0,
      waiting: 1,
      jobs: [],
      totalBilledCents: 0,
      hourPaidCents: null,
    });
    const none = await newCustomer(a, "Brand New");
    expect((await json(await history(a, none))).history).toMatchObject({
      quotes: [],
      jobs: [],
      hourPaidCents: null,
    });
  });

  it("gives another shop's person a 404 and shows nothing across", async () => {
    const res = await history(b, maple);
    expect(res.status).toBe(404);
    expect(JSON.stringify(await json(res))).not.toContain("Maple");
    const mine = await newCustomer(b, "Birch Customer");
    expect(JSON.stringify(await json(await history(b, mine)))).not.toContain("Reception desk");
  });
});

describe("a change to a job that is out with the customer", () => {
  it("is not a waiting quote or a quote to follow up, and the customer's history keeps the quote won at the job's price", async () => {
    const token = await newShop("fir.today@example.com", "Fir Today Shop");
    const customer = await newCustomer(token, "Oak Lane Books");
    const quoteId = await sentQuote(token, "Shop counter", null, customer);
    await settle(token, quoteId, "approved");
    const jobId = await startJob(token, quoteId);
    const before = await today(token);
    const started = await call(startChangeRoute, `/api/v1/jobs/${jobId}/change-orders`, {
      token,
      params: ctx(jobId),
      body: { reason: "Customer wants a second shelf" },
      headers: key(),
    });
    expect(started.status).toBe(201);
    // While it is being written the quote is a draft again: the history still shows it won.
    const drafting = (await json(await history(token, customer))).history;
    expect([drafting.won, drafting.waiting]).toEqual([1, 0]);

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
    // Out with the customer for a week: still not a quote waiting, and not a quote to follow up.
    // (It is a change to follow up, which has its own fields: see numbers-watch.test.ts.)
    await sentDaysAgo(quoteId, 7);
    const { changeFollowUps, ...after } = await today(token);
    const { changeFollowUps: changesBefore, ...beforeRest } = before;
    expect(changesBefore.count).toBe(0);
    expect(changeFollowUps).toMatchObject({ count: 1, firstJobId: jobId });
    expect(after).toEqual(beforeRest);
    expect((await numbers(token)).followUps).toMatchObject({ count: 0, valueCents: 0 });
    expect(JSON.stringify((await numbers(token)).followUps.quotes)).not.toContain("Shop counter");
    const waiting = (await json(await history(token, customer))).history;
    expect([waiting.won, waiting.waiting]).toEqual([1, 0]);
    expect(waiting.quotes).toHaveLength(1);
    expect(waiting.quotes[0]).toMatchObject({ outcome: "won", priceCents: 61_520 });
  });
});

describe("a job that was cancelled", () => {
  it("takes its quote out of won on every screen: it counts as cancelled, not won and not lost", async () => {
    const token = await newShop("ash.cancel@example.com", "Ash Cancel Shop");
    const res = await call(addCustomer, "/api/v1/customers", {
      token,
      body: { name: "Willow Cafe", source: "website" },
    });
    expect(res.status).toBe(201);
    const customer = (await json(res)).customer.id as string;
    // One job closed out (won), one job cancelled, one quote they said no to. Each is 61,520.
    await closedJob(token, "Counter", null, { Design: 60, Milling: 150 }, {}, customer);
    const calledOff = await sentQuote(token, "Bench", null, customer);
    await settle(token, calledOff, "approved");
    const jobId = await startJob(token, calledOff);
    await logTime(token, jobId, "Design", 30);
    const cancelled = await call(statusRoute, `/api/v1/jobs/${jobId}/status`, {
      token,
      params: ctx(jobId),
      body: { status: "cancelled" },
    });
    expect(cancelled.status).toBe(200);
    await settle(token, await sentQuote(token, "Shelf", null, customer), "declined");

    const n = await numbers(token);
    // Your numbers: won 1 at 61,520, lost 1, cancelled 1; the win rate is 1 in 2.
    expect(n.quotes).toMatchObject({
      won: 1,
      lost: 1,
      cancelled: 1,
      waiting: 0,
      wonValueCents: 61_520,
      winRatePercent: 50,
    });
    // Where customers came from agrees, and so do the lost reasons.
    const website = n.sources.bySource.find((s: { source: string }) => s.source === "website");
    expect(website).toMatchObject({ won: 1, lost: 1, wonValueCents: 61_520, winRatePercent: 50 });
    expect(n.lostReasons.lost).toBe(1);
    // A cancelled job is not booked work and is not waiting on anyone.
    expect(n.workBooked.moneyToComeCents).toBe(0);
    expect(n.followUps.count).toBe(0);

    // The customer's history says the same.
    const h = (await json(await history(token, customer))).history;
    expect([h.won, h.lost, h.waiting, h.cancelled]).toEqual([1, 1, 0, 1]);
    expect(h.quotes.find((q: { id: string }) => q.id === calledOff)).toMatchObject({
      outcome: "cancelled",
    });
  });
});
