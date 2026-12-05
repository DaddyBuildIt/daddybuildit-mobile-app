// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as planRoute } from "@/app/api/v1/plan/route";
import { POST as startJobRoute, GET as listJobsRoute } from "@/app/api/v1/jobs/route";
import { POST as startChangeRoute } from "@/app/api/v1/jobs/[id]/change-orders/route";
import { GET as getJobRoute } from "@/app/api/v1/jobs/[id]/route";
import { POST as closeOutRoute } from "@/app/api/v1/jobs/[id]/close-out/route";
import { POST as addExpenseRoute } from "@/app/api/v1/jobs/[id]/expenses/route";
import { POST as statusRoute } from "@/app/api/v1/jobs/[id]/status/route";
import { POST as timeRoute } from "@/app/api/v1/jobs/[id]/time-entries/route";
import { PUT as putDraft } from "@/app/api/v1/quotes/[id]/draft/route";
import { POST as closeRoute } from "@/app/api/v1/quotes/[id]/close/route";
import { POST as sendRoute } from "@/app/api/v1/quotes/[id]/send/route";
import { POST as versionsRoute } from "@/app/api/v1/quotes/[id]/versions/route";
import { GET as getQuoteRoute } from "@/app/api/v1/quotes/[id]/route";
import { POST as addQuote } from "@/app/api/v1/quotes/route";
import { POST as approveRoute } from "@/app/api/v1/public/quotes/approve/route";
import { POST as exportRoute } from "@/app/api/v1/export/route";
import { POST as deleteShop } from "@/app/api/v1/shop/delete/route";
import { PUT as putRate } from "@/app/api/v1/shop-rate/route";
import { POST as shops } from "@/app/api/v1/shops/route";
import { setConfigForTests } from "@/server/config";
import { MemoryRateLimiter, setRateLimiterForTests } from "@/server/rate-limit";
import { call, signIn, startServer, stopServer, testConfig } from "./harness";

let db: DbConnection;
let a: string; // owner of Alder (reaches the limit)
let b: string; // owner of Birch (no closed jobs)
let c: string; // owner of Cedar (reaches the limit, then pays)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as any;
const ctx = (id: string, more: Record<string, string> = {}) => ({ id, ...more });
let keyCount = 0;
const key = () => ({ "idempotency-key": `plan-key-${++keyCount}-${Date.now()}` });
const newId = () => crypto.randomUUID();

/** The server's settings for the next calls. One closed job is free in these tests. */
function settings(enforced: boolean, freeJobs = 1) {
  setConfigForTests(
    testConfig({
      BB_PLAN_LIMIT_ENFORCED: enforced ? "1" : "0",
      BB_FREE_CLOSED_JOBS: String(freeJobs),
    }),
  );
}

const worked = (title: string) => ({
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
});

async function draftQuote(token: string, title: string) {
  const made = await call(addQuote, "/api/v1/quotes", { token, body: { title } });
  expect(made.status).toBe(201);
  const id = (await json(made)).quote.id as string;
  const saved = await call(putDraft, `/api/v1/quotes/${id}/draft`, {
    method: "PUT",
    token,
    params: ctx(id),
    body: worked(title),
  });
  expect(saved.status).toBe(200);
  const fingerprint = (
    await db.query<{ fingerprint: string }>(
      "select fingerprint from app.quote_versions where quote_id = $1 order by version_no desc limit 1",
      [id],
    )
  ).rows[0]!.fingerprint;
  return { id, fingerprint };
}

const send = (token: string, q: { id: string; fingerprint: string }) =>
  call(sendRoute, `/api/v1/quotes/${q.id}/send`, {
    token,
    params: ctx(q.id),
    body: { fingerprint: q.fingerprint },
    headers: key(),
  });

/** A sent quote, with the customer's link token. */
async function sentQuote(token: string, title: string) {
  const q = await draftQuote(token, title);
  const res = await send(token, q);
  expect(res.status).toBe(201);
  const link = (await json(res)).link.url as string;
  return { ...q, linkToken: link.split("/q/")[1]! };
}

const start = (token: string, quoteId: string) =>
  call(startJobRoute, "/api/v1/jobs", { token, body: { quoteId }, headers: key() });

/** A sent, approved quote (the maker marked it approved). */
async function approvedQuote(token: string, title: string) {
  const q = await sentQuote(token, title);
  const res = await call(closeRoute, `/api/v1/quotes/${q.id}/close`, {
    token,
    params: ctx(q.id),
    body: { outcome: "approved" },
  });
  expect(res.status).toBe(200);
  return q;
}

async function startedJob(token: string, title: string): Promise<string> {
  const q = await approvedQuote(token, title);
  const res = await start(token, q.id);
  expect(res.status).toBe(201);
  return (await json(res)).job.id as string;
}

async function closeJobOut(token: string, jobId: string) {
  const done = await call(statusRoute, `/api/v1/jobs/${jobId}/status`, {
    token,
    params: ctx(jobId),
    body: { status: "done" },
  });
  expect(done.status).toBe(200);
  return call(closeOutRoute, `/api/v1/jobs/${jobId}/close-out`, {
    token,
    params: ctx(jobId),
    body: {},
    headers: key(),
  });
}

const plan = async (token: string) => {
  const res = await call(planRoute, "/api/v1/plan", { token });
  expect(res.status).toBe(200);
  return (await json(res)).plan;
};

const shopId = async (name: string) =>
  (await db.query<{ id: string }>("select id from app.organizations where name = $1", [name]))
    .rows[0]!.id;

/** Insert the subscription row the way the table's owner does (the app itself can only read it). */
async function subscribe(name: string, status: string) {
  await db.query("delete from app.subscriptions where org_id = $1", [await shopId(name)]);
  await db.query(
    `insert into app.subscriptions (org_id, provider_customer_id, provider_subscription_id, plan, status)
     values ($1, $2, $3, 'solo', $4)`,
    [await shopId(name), `cus_plan_${status}`, `sub_plan_${name}_${status}`.slice(0, 90), status],
  );
}

// Jobs started before the limit was reached, and quotes made ready beforehand.
let runningJob: string; // Alder: started, never closed until the end
let nextQuote: string; // Alder: an approved quote with no job yet
let sentBefore: { id: string; fingerprint: string; linkToken: string }; // Alder: sent, waiting for the customer
let waitingForYes: { id: string; fingerprint: string; linkToken: string }; // Alder: sent, the customer says yes later
let draftReady: { id: string; fingerprint: string }; // Alder: a draft ready to send

beforeAll(async () => {
  db = await startServer();
  settings(false);
  a = await signIn(db, "alder.plan@example.com");
  b = await signIn(db, "birch.plan@example.com");
  c = await signIn(db, "cedar.plan@example.com");
  for (const [token, shopName] of [
    [a, "Alder Plan Shop"],
    [b, "Birch Plan Shop"],
    [c, "Cedar Plan Shop"],
  ] as const) {
    expect(
      (
        await call(shops, "/api/v1/shops", {
          token,
          body: { shopName, yourName: "Demo Person", timeZone: "America/New_York" },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await call(putRate, "/api/v1/shop-rate", {
          method: "PUT",
          token,
          body: {
            overheadLines: [{ id: "overhead", name: "Overhead", monthlyCents: 110_000 }],
            payWantedYearCents: 5_500_000,
            weeksPerYear: 48,
            hoursPerWeek: 40,
            billablePercent: 50,
          },
        })
      ).status,
    ).toBe(200);
  }
  // Alder: one job closed (the free limit of 1), one running, one approved quote waiting,
  // one quote sent and waiting for the customer, and one draft ready to send.
  const first = await startedJob(a, "Alder first job");
  runningJob = await startedJob(a, "Alder running job");
  nextQuote = (await approvedQuote(a, "Alder next quote")).id;
  sentBefore = await sentQuote(a, "Alder waiting for yes");
  waitingForYes = await sentQuote(a, "Alder waiting for yes too");
  draftReady = await draftQuote(a, "Alder draft to send");
  expect((await closeJobOut(a, first)).status).toBe(201);
  // Cedar: one job closed too.
  expect((await closeJobOut(c, await startedJob(c, "Cedar first job"))).status).toBe(201);
});
afterAll(async () => {
  setConfigForTests(undefined);
  await stopServer(db);
});
beforeEach(() => setRateLimiterForTests(new MemoryRateLimiter()));

describe("where a shop stands (GET /api/v1/plan)", () => {
  it("counts closed jobs from close-outs and says what is enforced", async () => {
    settings(false);
    expect(await plan(a)).toEqual({
      state: "limit_reached",
      closedJobs: 1,
      freeLimit: 1,
      priceCents: 3900,
      enforced: false,
    });
    expect(await plan(b)).toMatchObject({ state: "free", closedJobs: 0 });
  });

  it("uses the settings: price, free jobs and enforcement", async () => {
    setConfigForTests(
      testConfig({
        BB_PLAN_PRICE_CENTS: "4900",
        BB_FREE_CLOSED_JOBS: "3",
        BB_PLAN_LIMIT_ENFORCED: "1",
      }),
    );
    expect(await plan(a)).toEqual({
      state: "free",
      closedJobs: 1,
      freeLimit: 3,
      priceCents: 4900,
      enforced: true,
    });
  });

  it("needs a signed-in shop", async () => {
    expect((await call(planRoute, "/api/v1/plan", {})).status).toBe(401);
  });

  it("never shows one shop another's plan", async () => {
    settings(true);
    await subscribe("Cedar Plan Shop", "active");
    expect(await plan(c)).toMatchObject({ state: "subscribed", closedJobs: 1 });
    expect(await plan(a)).toMatchObject({ state: "limit_reached", closedJobs: 1 });
    expect(await plan(b)).toMatchObject({ state: "free", closedJobs: 0 });
    // Cedar's subscription does not free Alder's actions either.
    expect((await start(a, nextQuote)).status).toBe(402);
    await db.query("delete from app.subscriptions where org_id = $1", [
      await shopId("Cedar Plan Shop"),
    ]);
  });

  it("follows the subscription's status", async () => {
    settings(true);
    for (const [status, state] of [
      ["trialing", "subscribed"],
      ["active", "subscribed"],
      ["past_due", "subscribed"],
      ["canceled", "limit_reached"],
      ["incomplete", "limit_reached"],
      ["incomplete_expired", "limit_reached"],
      ["unpaid", "limit_reached"],
      ["paused", "limit_reached"],
    ] as const) {
      await subscribe("Cedar Plan Shop", status);
      expect((await plan(c)).state, status).toBe(state);
    }
    await db.query("delete from app.subscriptions where org_id = $1", [
      await shopId("Cedar Plan Shop"),
    ]);
  });
});

describe("the limit, enforced and at the limit", () => {
  it("refuses starting a new job with one plain message and one code", async () => {
    settings(true);
    const res = await start(a, nextQuote);
    expect(res.status).toBe(402);
    const body = await json(res);
    expect(body.error.code).toBe("plan_limit_reached");
    expect(body.error.message).toMatch(/paid plan/);
    expect(body.action).toBe("start_job");
    expect(body.error.message).not.toMatch(/[–—]/);
    expect(await db.query("select 1 from app.jobs where quote_id = $1", [nextQuote])).toMatchObject(
      {
        rows: [],
      },
    );
  });

  it("refuses sending a quote, the same code, and sends nothing", async () => {
    settings(true);
    const res = await send(a, draftReady);
    expect(res.status).toBe(402);
    const body = await json(res);
    expect(body.error.code).toBe("plan_limit_reached");
    expect(body.action).toBe("send_quote");
    const stored = await db.query<{ status: string }>(
      "select status from app.quotes where id = $1",
      [draftReady.id],
    );
    expect(stored.rows[0]!.status).toBe("draft");
  });

  it("still lets a draft and a new version be made, and refuses sending that version", async () => {
    settings(true);
    const made = await call(addQuote, "/api/v1/quotes", {
      token: a,
      body: { title: "Still can draft" },
    });
    expect(made.status).toBe(201);
    const v = await call(versionsRoute, `/api/v1/quotes/${sentBefore.id}/versions`, {
      token: a,
      params: ctx(sentBefore.id),
      body: {},
      headers: key(),
    });
    expect(v.status).toBe(201);
    const fingerprint = (
      await db.query<{ fingerprint: string }>(
        "select fingerprint from app.quote_versions where quote_id = $1 order by version_no desc limit 1",
        [sentBefore.id],
      )
    ).rows[0]!.fingerprint;
    expect((await send(a, { id: sentBefore.id, fingerprint })).status).toBe(402);
  });

  it("lets everything else carry on", async () => {
    settings(true);
    const jobId = runningJob;
    expect((await call(listJobsRoute, "/api/v1/jobs", { token: a })).status).toBe(200);
    expect(
      (await call(getJobRoute, `/api/v1/jobs/${jobId}`, { token: a, params: ctx(jobId) })).status,
    ).toBe(200);
    expect(
      (
        await call(getQuoteRoute, `/api/v1/quotes/${sentBefore.id}`, {
          token: a,
          params: ctx(sentBefore.id),
        })
      ).status,
    ).toBe(200);
    const clientId = newId();
    expect(
      (
        await call(timeRoute, `/api/v1/jobs/${jobId}/time-entries`, {
          token: a,
          params: ctx(jobId),
          body: { clientId, stage: "Design", minutes: 30 },
          headers: { "idempotency-key": clientId },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await call(addExpenseRoute, `/api/v1/jobs/${jobId}/expenses`, {
          token: a,
          params: ctx(jobId),
          body: { kind: "material", name: "Boards", amountCents: 4500, spentOn: "2026-12-01" },
          headers: key(),
        })
      ).status,
    ).toBe(201);
    // The customer's approval link still works.
    expect(
      (
        await call(approveRoute, "/api/v1/public/quotes/approve", {
          body: {
            token: waitingForYes.linkToken,
            fingerprint: waitingForYes.fingerprint,
            typedName: "Pat Example",
          },
          headers: { "x-forwarded-for": "192.0.2.77" },
        })
      ).status,
    ).toBe(200);
    // Export works.
    expect((await call(exportRoute, "/api/v1/export", { token: a, body: {} })).status).toBe(200);
    // Closing out the running job works, and the count goes up.
    expect((await closeJobOut(a, jobId)).status).toBe(201);
    expect((await plan(a)).closedJobs).toBe(2);
  });

  it("still sends a change to a job that is already running, and still refuses a new quote", async () => {
    // A job started while the shop was under the limit.
    settings(false);
    const jobId = await startedJob(a, "Alder job that changes");
    settings(true);
    const started = await call(startChangeRoute, `/api/v1/jobs/${jobId}/change-orders`, {
      token: a,
      params: ctx(jobId),
      body: { reason: "Customer asked for a shelf" },
      headers: key(),
    });
    expect(started.status).toBe(201);
    const quoteId = (await json(started)).quoteId as string;
    const fingerprint = (
      await db.query<{ fingerprint: string }>(
        "select fingerprint from app.quote_versions where quote_id = $1 order by version_no desc limit 1",
        [quoteId],
      )
    ).rows[0]!.fingerprint;
    const sent = await send(a, { id: quoteId, fingerprint });
    expect(sent.status).toBe(201);
    // Another shop's job does not open the door, and neither does an id that is not an id.
    expect((await send(a, draftReady)).status).toBe(402);
    const bad = await send(a, { id: "not-an-id", fingerprint });
    expect(bad.status).toBe(402);
  });

  it("a repeat of a send that already worked still gets its stored answer", async () => {
    // Cedar pays, sends, then the subscription ends: the same key still answers the same.
    settings(true);
    await subscribe("Cedar Plan Shop", "active");
    const q = await draftQuote(c, "Cedar sent while paying");
    const headers = key();
    const first = await call(sendRoute, `/api/v1/quotes/${q.id}/send`, {
      token: c,
      params: ctx(q.id),
      body: { fingerprint: q.fingerprint },
      headers,
    });
    expect(first.status).toBe(201);
    await subscribe("Cedar Plan Shop", "canceled");
    const again = await call(sendRoute, `/api/v1/quotes/${q.id}/send`, {
      token: c,
      params: ctx(q.id),
      body: { fingerprint: q.fingerprint },
      headers,
    });
    expect(again.status).toBe(201);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    await db.query("delete from app.subscriptions where org_id = $1", [
      await shopId("Cedar Plan Shop"),
    ]);
  });
});

describe("the limit when it should not bite", () => {
  it("refuses nothing while the limit is not enforced, even at the limit", async () => {
    settings(false);
    expect((await plan(a)).state).toBe("limit_reached");
    const res = await send(a, draftReady);
    expect(res.status).toBe(201);
    expect((await start(a, nextQuote)).status).toBe(201);
  });

  it("refuses nothing for a shop with a live subscription", async () => {
    settings(true);
    await subscribe("Cedar Plan Shop", "trialing");
    const q = await approvedQuote(c, "Cedar second job quote");
    expect((await start(c, q.id)).status).toBe(201);
    expect((await send(c, await draftQuote(c, "Cedar another"))).status).toBe(201);
  });

  it("refuses nothing below the limit, and counts only this shop", async () => {
    settings(true);
    const q = await approvedQuote(b, "Birch quote");
    expect((await start(b, q.id)).status).toBe(201);
  });

  it("lets a shop that reached the limit export and delete its account", async () => {
    settings(true);
    expect((await call(exportRoute, "/api/v1/export", { token: a, body: {} })).status).toBe(200);
    const res = await call(deleteShop, "/api/v1/shop/delete", {
      token: a,
      body: { shopNameTyped: "Alder Plan Shop" },
    });
    expect(res.status).toBe(200);
  });
});
