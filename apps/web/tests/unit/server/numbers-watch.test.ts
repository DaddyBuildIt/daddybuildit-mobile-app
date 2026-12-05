// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as todayRoute } from "@/app/api/v1/numbers/today/route";
import { GET as kindRoute } from "@/app/api/v1/numbers/kind/[id]/route";
import { POST as addKind } from "@/app/api/v1/job-types/route";
import { GET as numbersRoute } from "@/app/api/v1/numbers/route";
import { POST as startJobRoute } from "@/app/api/v1/jobs/route";
import { POST as dropChangeRoute } from "@/app/api/v1/jobs/[id]/change-orders/[changeId]/drop/route";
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

async function newKind(token: string, name: string): Promise<string> {
  const res = await call(addKind, "/api/v1/job-types", {
    token,
    body: { name, stages: ["Design", "Milling"] },
  });
  expect(res.status).toBe(201);
  return (await json(res)).jobType.id;
}

const kindNumbers = (token: string, id: string) =>
  call(kindRoute, `/api/v1/numbers/kind/${id}`, { token, params: ctx(id) });

/**
 * Starts a change to the job, makes it 60 minutes more of Milling (a new price) and sends it.
 * Returns the change's price less the job's price, as the server worked it.
 */
async function sendChange(
  token: string,
  jobId: string,
  quoteId: string,
  milling = 210,
  title = "Counter",
) {
  const started = await call(startChangeRoute, `/api/v1/jobs/${jobId}/change-orders`, {
    token,
    params: ctx(jobId),
    body: { reason: "Customer wants a bigger top" },
    headers: key(),
  });
  expect(started.status).toBe(201);
  const draft = worked(title, {
    labour: [
      { id: "l1", stage: "Design", minutes: 60 },
      { id: "l2", stage: "Milling", minutes: milling },
    ],
  });
  // The first save is refused with the server's own price, which the second one then uses.
  const guess = await call(putDraft, `/api/v1/quotes/${quoteId}/draft`, {
    method: "PUT",
    token,
    params: ctx(quoteId),
    body: { ...draft, expectedPriceCents: 1 },
  });
  expect(guess.status).toBe(409);
  const price = (await json(guess)).current.priceCents as number;
  const saved = await call(putDraft, `/api/v1/quotes/${quoteId}/draft`, {
    method: "PUT",
    token,
    params: ctx(quoteId),
    body: { ...draft, expectedPriceCents: price },
  });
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
  return price - 61_520;
}

/** Moves only the newest version's send time, so the job's own version keeps its date. */
async function changeSentDaysAgo(quoteId: string, days: number) {
  await db.query("alter table app.quote_versions disable trigger quote_versions_frozen");
  try {
    await db.query(
      `update app.quote_versions set sent_at = now() - make_interval(days => $2::int)
        where quote_id = $1
          and version_no = (select max(version_no) from app.quote_versions where quote_id = $1)`,
      [quoteId, days],
    );
  } finally {
    await db.query("alter table app.quote_versions enable trigger quote_versions_frozen");
  }
}

describe("GET /api/v1/numbers/kind/[id] (jobs like this)", () => {
  let a: string;
  let b: string;
  let table: string;
  let shelf: string;
  let untouched: string;

  beforeAll(async () => {
    a = await newShop("alder.kind@example.com", "Alder Kind Shop");
    b = await newShop("birch.kind@example.com", "Birch Kind Shop");
    table = await newKind(a, "Dining table");
    shelf = await newKind(a, "Bookshelf");
    untouched = await newKind(a, "Garden gate");
    // Two closed tables, as in the other numbers tests: 190 and 255 minutes,
    // 86,540 over 445 minutes = 11,668 an hour. Quoted Design 60 + Milling 150 each:
    // Design 90 + 60 = 150 against 120 (30 over, 25 percent); Milling 100 + 195 = 295 against 300 (5 under).
    await closedJob(
      a,
      "Table one",
      table,
      { Design: 90, Milling: 100 },
      { material: 30_000, extra: 2_000 },
    );
    await closedJob(a, "Table two", table, { Design: 60, Milling: 195 }, { material: 4_500 });
    // One closed shelf, 600 minutes: (61,520 - 100) x 60 / 600 = 6,142 an hour, below the 7,104 rate.
    await closedJob(a, "Shelf one", shelf, { Design: 100, Milling: 500 }, { material: 100 });
    // A table in the shop of B, which A must never see in its figures.
    const bTable = await newKind(b, "Dining table");
    await closedJob(b, "Birch table", bTable, { Design: 30 }, {});
  });

  it("needs a signed-in shop, and a real id", async () => {
    expect(
      (await call(kindRoute, `/api/v1/numbers/kind/${table}`, { params: ctx(table) })).status,
    ).toBe(401);
    expect((await kindNumbers(a, "not-an-id")).status).toBe(404);
    expect((await kindNumbers(a, newId())).status).toBe(404);
  });

  it("works the figures by hand: sums first, then one division, over this kind only", async () => {
    const res = await kindNumbers(a, table);
    expect(res.status).toBe(200);
    const v = await json(res);
    expect(v.kind).toEqual({ id: table, name: "Dining table" });
    expect(v).toMatchObject({
      shopRateCents: 7_104,
      jobs: 2,
      jobsWithTime: 2,
      hourPaidCents: 11_668,
      versusShopRate: "above",
    });
    // Design ran over the most: 30 minutes over 120 quoted is 25 percent.
    expect(v.worstStage).toEqual({ stage: "Design", differenceMinutes: 30, percentOver: 25 });
  });

  it("agrees with the numbers screen for that kind", async () => {
    const n = await numbers(a);
    const row = n.closedJobs.byKind.find((k: { kindId: string }) => k.kindId === table);
    const v = await json(await kindNumbers(a, table));
    expect(v.hourPaidCents).toBe(row.hourPaidCents);
    expect(v.jobs).toBe(row.jobs);
  });

  it("keeps each kind apart", async () => {
    const v = await json(await kindNumbers(a, shelf));
    expect(v).toMatchObject({ jobs: 1, hourPaidCents: 6_142, versusShopRate: "below" });
    // Design 100 against 60 (40 over, 67 percent) and Milling 500 against 150 (350 over, 233 percent).
    expect(v.worstStage).toEqual({ stage: "Milling", differenceMinutes: 350, percentOver: 233 });
  });

  it("gives a kind with no closed job zero jobs and no figures", async () => {
    const v = await json(await kindNumbers(a, untouched));
    expect(v).toMatchObject({ jobs: 0, jobsWithTime: 0, hourPaidCents: null, worstStage: null });
  });

  it("gives another shop's kind a plain 404 and shows nothing across", async () => {
    const res = await kindNumbers(b, table);
    expect(res.status).toBe(404);
    expect(JSON.stringify(await json(res))).not.toContain("Dining");
    // B's own kind shows one job of its own, never A's two.
    const own = await db.query<{ id: string }>(
      "select id from app.job_types where name = 'Dining table' and id <> $1",
      [table],
    );
    const v = await json(await kindNumbers(b, own.rows[0]!.id));
    expect(v.jobs).toBe(1);
  });

  it("gives a shop with no shop rate figures but no comparison", async () => {
    const c = await newShop("cedar.kind@example.com", "Cedar Kind Shop", false);
    const k = await newKind(c, "Chair");
    const v = await json(await kindNumbers(c, k));
    expect(v).toMatchObject({ jobs: 0, shopRateCents: null, versusShopRate: null });
  });
});

describe("a job close to its quoted time", () => {
  it("counts a job once a stage reaches 80 percent of the version the job is on, and not a minute before", async () => {
    const token = await newShop("fir.near@example.com", "Fir Near Shop");
    const other = await newShop("pine.near@example.com", "Pine Near Shop");
    // Milling is quoted 150 minutes: 80 percent is 120.
    const quoteId = await sentQuote(token, "Near table", null);
    await settle(token, quoteId, "approved");
    const jobId = await startJob(token, quoteId);
    expect((await today(token)).nearQuoted).toEqual({ count: 0, firstJobId: null });
    await logTime(token, jobId, "Milling", 119);
    expect((await today(token)).nearQuoted.count).toBe(0);
    await logTime(token, jobId, "Milling", 1);
    expect((await today(token)).nearQuoted).toEqual({ count: 1, firstJobId: jobId });
    // Exactly on the quote is still close; one minute past is over, so no longer counted.
    await logTime(token, jobId, "Milling", 30);
    expect((await today(token)).nearQuoted.count).toBe(1);
    await logTime(token, jobId, "Milling", 1);
    expect((await today(token)).nearQuoted.count).toBe(0);
    // Another shop sees none of it.
    expect((await today(other)).nearQuoted).toEqual({ count: 0, firstJobId: null });
  });

  it("measures against the version the job is on, never the newest version of the quote", async () => {
    const token = await newShop("larch.near@example.com", "Larch Near Shop");
    const quoteId = await sentQuote(token, "Changing table", null);
    await settle(token, quoteId, "approved");
    const jobId = await startJob(token, quoteId);
    await logTime(token, jobId, "Milling", 128);
    expect((await today(token)).nearQuoted).toEqual({ count: 1, firstJobId: jobId });
    // A change that quotes Milling at 400 minutes is out with the customer: the job is still
    // measured against the 150 it is on.
    await sendChange(token, jobId, quoteId, 400);
    expect((await today(token)).nearQuoted).toEqual({ count: 1, firstJobId: jobId });
    // Once the change is approved the job moves to it: 128 of 400 is 32 percent.
    await settle(token, quoteId, "approved");
    expect((await today(token)).nearQuoted.count).toBe(0);
  });

  it("does not count a job that is done or closed", async () => {
    const token = await newShop("elm.near@example.com", "Elm Near Shop");
    const quoteId = await sentQuote(token, "Finished table", null);
    await settle(token, quoteId, "approved");
    const jobId = await startJob(token, quoteId);
    await logTime(token, jobId, "Milling", 140);
    expect((await today(token)).nearQuoted.count).toBe(1);
    const done = await call(statusRoute, `/api/v1/jobs/${jobId}/status`, {
      token,
      params: ctx(jobId),
      body: { status: "done" },
    });
    expect(done.status).toBe(200);
    expect((await today(token)).nearQuoted.count).toBe(0);
  });
});

describe("a change that waits", () => {
  it("shows after more than 5 whole days, with only the difference, and never as waiting money", async () => {
    const token = await newShop("ash.change@example.com", "Ash Change Shop");
    const other = await newShop("oak.change@example.com", "Oak Change Shop");
    const quoteId = await sentQuote(token, "Counter", null);
    await settle(token, quoteId, "approved");
    const jobId = await startJob(token, quoteId);
    const before = await today(token);
    const difference = await sendChange(token, jobId, quoteId);
    // 60 more minutes at 71.04 an hour is 7,104 of cost, 10,149 of price at a 30 percent margin.
    expect(difference).toBe(10_149);

    // Out for 5 whole days (and part of the sixth): not yet.
    await changeSentDaysAgo(quoteId, 5);
    expect((await today(token)).changeFollowUps).toEqual({
      count: 0,
      differenceCents: 0,
      firstJobId: null,
    });
    expect((await numbers(token)).followUps.changes).toEqual([]);

    // Out for 6 days: it shows, linked to the job.
    await changeSentDaysAgo(quoteId, 6);
    const t = await today(token);
    expect(t.changeFollowUps).toEqual({ count: 1, differenceCents: 10_149, firstJobId: jobId });
    // Its money is not waiting money and not a quote to follow up.
    expect(t.waiting).toEqual(before.waiting);
    expect(t.followUps).toEqual({ count: 0, valueCents: 0 });
    const n = await numbers(token);
    expect(n.quotes.waiting).toBe(0);
    expect(n.quotes.waitingValueCents).toBe(0);
    expect(n.followUps).toMatchObject({
      count: 0,
      valueCents: 0,
      quotes: [],
      changesDifferenceCents: 10_149,
    });
    expect(n.followUps.changes).toEqual([
      {
        id: expect.any(String),
        jobId,
        title: "Counter",
        customerName: null,
        differenceCents: 10_149,
        daysWaiting: 6,
      },
    ]);
    // Another shop sees none of it.
    expect((await today(other)).changeFollowUps.count).toBe(0);
    expect(JSON.stringify((await numbers(other)).followUps)).not.toContain("Counter");
  });

  it("goes away when the change is dropped", async () => {
    const token = await newShop("yew.change@example.com", "Yew Change Shop");
    const quoteId = await sentQuote(token, "Bench", null);
    await settle(token, quoteId, "approved");
    const jobId = await startJob(token, quoteId);
    await sendChange(token, jobId, quoteId);
    await changeSentDaysAgo(quoteId, 8);
    expect((await today(token)).changeFollowUps.count).toBe(1);
    const changeId = (
      await db.query<{ id: string }>("select id from app.change_orders where job_id = $1", [jobId])
    ).rows[0]!.id;
    const dropped = await call(
      dropChangeRoute,
      `/api/v1/jobs/${jobId}/change-orders/${changeId}/drop`,
      {
        token,
        params: { id: jobId, changeId },
        body: {},
        headers: key(),
      },
    );
    expect(dropped.status).toBe(200);
    expect((await today(token)).changeFollowUps.count).toBe(0);
    expect((await numbers(token)).followUps.changes).toEqual([]);
  });

  it("counts a lower price as a negative difference", async () => {
    const token = await newShop("fig.change@example.com", "Fig Change Shop");
    const quoteId = await sentQuote(token, "Small job", null);
    await settle(token, quoteId, "approved");
    const jobId = await startJob(token, quoteId);
    // 60 fewer minutes of Milling: 7,104 less cost, 10,149 less price.
    const difference = await sendChange(token, jobId, quoteId, 90);
    expect(difference).toBe(-10_149);
    await changeSentDaysAgo(quoteId, 7);
    expect((await today(token)).changeFollowUps).toMatchObject({
      count: 1,
      differenceCents: -10_149,
    });
  });
});
