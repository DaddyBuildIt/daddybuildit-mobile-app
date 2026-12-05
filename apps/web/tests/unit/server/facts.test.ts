// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as numbersRoute } from "@/app/api/v1/numbers/route";
import { GET as listCustomers, POST as addCustomer } from "@/app/api/v1/customers/route";
import { GET as getCustomer, PATCH as patchCustomer } from "@/app/api/v1/customers/[id]/route";
import { POST as exportRoute } from "@/app/api/v1/export/route";
import { POST as startJobRoute } from "@/app/api/v1/jobs/route";
import { GET as getJob } from "@/app/api/v1/jobs/[id]/route";
import { POST as closeOutRoute } from "@/app/api/v1/jobs/[id]/close-out/route";
import { POST as statusRoute } from "@/app/api/v1/jobs/[id]/status/route";
import { POST as timeRoute } from "@/app/api/v1/jobs/[id]/time-entries/route";
import { GET as getQuote } from "@/app/api/v1/quotes/[id]/route";
import { PUT as putDraft } from "@/app/api/v1/quotes/[id]/draft/route";
import { POST as closeRoute } from "@/app/api/v1/quotes/[id]/close/route";
import { POST as linksRoute } from "@/app/api/v1/quotes/[id]/links/route";
import { POST as sendRoute } from "@/app/api/v1/quotes/[id]/send/route";
import { POST as versionsRoute } from "@/app/api/v1/quotes/[id]/versions/route";
import { POST as addQuote } from "@/app/api/v1/quotes/route";
import { PUT as putRate } from "@/app/api/v1/shop-rate/route";
import { POST as shops } from "@/app/api/v1/shops/route";
import { readPublicQuote } from "@/server/public-quote";
import { MemoryRateLimiter, setRateLimiterForTests } from "@/server/rate-limit";
import { call, signIn, startServer, stopServer } from "./harness";

/**
 * The facts collected with one tap (migration 0008), through the routes: when
 * a customer opened a quote, why a quote was lost, why a job ran over and
 * where a customer came from. Each is optional, a short code from a fixed
 * list, read back by the read routes, in the export and in the shop numbers,
 * and never seen by another shop.
 */

let db: DbConnection;
let a: string; // owner of Alder
let b: string; // owner of Birch
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as any;
const ctx = (id: string) => ({ id });
let keyCount = 0;
const key = () => ({ "idempotency-key": `facts-key-${++keyCount}-${Date.now()}` });

const RATE = {
  overheadLines: [{ id: "overhead", name: "Overhead", monthlyCents: 110_000 }],
  payWantedYearCents: 5_500_000,
  weeksPerYear: 48,
  hoursPerWeek: 40,
  billablePercent: 50,
};

async function newShop(email: string, shopName: string) {
  const token = await signIn(db, email);
  const res = await call(shops, "/api/v1/shops", {
    token,
    body: { shopName, yourName: "Demo Person", timeZone: "America/New_York" },
  });
  expect(res.status).toBe(201);
  expect(
    (await call(putRate, "/api/v1/shop-rate", { method: "PUT", token, body: RATE })).status,
  ).toBe(200);
  return token;
}

beforeAll(async () => {
  db = await startServer();
  a = await newShop("facts.alder@example.com", "Alder Demo Works");
  b = await newShop("facts.birch@example.com", "Birch Demo Works");
});
afterAll(async () => {
  await stopServer(db);
});
beforeEach(() => setRateLimiterForTests(new MemoryRateLimiter()));

/** Price 61,520, with 60 + 150 = 210 minutes quoted. */
const worked = (title: string, customerId: string | null) => ({
  title,
  customerId,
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

/** A sent quote. Returns its id and the customer's link token. */
async function sentQuote(token: string, title: string, customerId: string | null = null) {
  const made = await call(addQuote, "/api/v1/quotes", { token, body: { title } });
  expect(made.status).toBe(201);
  const id = (await json(made)).quote.id as string;
  const saved = await call(putDraft, `/api/v1/quotes/${id}/draft`, {
    method: "PUT",
    token,
    params: ctx(id),
    body: worked(title, customerId),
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
  const link = (await json(sent)).link.url as string;
  return { id, link: link.split("/q/")[1]! };
}

const close = (token: string, id: string, body: Record<string, unknown>) =>
  call(closeRoute, `/api/v1/quotes/${id}/close`, { token, params: ctx(id), body });

const quote = async (token: string, id: string) =>
  (await json(await call(getQuote, `/api/v1/quotes/${id}`, { token, params: ctx(id) }))).quote;

async function newCustomer(token: string, body: Record<string, unknown>): Promise<string> {
  const res = await call(addCustomer, "/api/v1/customers", { token, body });
  expect(res.status).toBe(201);
  return (await json(res)).customer.id;
}

/** A job from a quote approved by hand, with time logged, marked done. */
async function doneJob(
  token: string,
  title: string,
  minutes: Record<string, number>,
  customerId: string | null = null,
) {
  const { id: quoteId } = await sentQuote(token, title, customerId);
  expect((await close(token, quoteId, { outcome: "approved" })).status).toBe(200);
  const started = await call(startJobRoute, "/api/v1/jobs", {
    token,
    body: { quoteId },
    headers: key(),
  });
  expect(started.status).toBe(201);
  const jobId = (await json(started)).job.id as string;
  for (const [stage, m] of Object.entries(minutes)) {
    const clientId = crypto.randomUUID();
    const res = await call(timeRoute, `/api/v1/jobs/${jobId}/time-entries`, {
      token,
      params: ctx(jobId),
      body: { clientId, stage, minutes: m },
      headers: { "idempotency-key": clientId },
    });
    expect(res.status).toBe(201);
  }
  const done = await call(statusRoute, `/api/v1/jobs/${jobId}/status`, {
    token,
    params: ctx(jobId),
    body: { status: "done" },
  });
  expect(done.status).toBe(200);
  return { jobId, quoteId };
}

const closeOut = (token: string, jobId: string, body: Record<string, unknown> = {}) =>
  call(closeOutRoute, `/api/v1/jobs/${jobId}/close-out`, {
    token,
    params: ctx(jobId),
    body,
    headers: key(),
  });

const numbers = async (token: string, period = "all") =>
  json(await call(numbersRoute, `/api/v1/numbers?period=${period}`, { token }));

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

describe("when a customer opened a quote", () => {
  it("the quote says not opened yet, then when and how often the current link was opened", async () => {
    const { id, link } = await sentQuote(a, "Opened table");
    const before = (await quote(a, id)).opened;
    expect(before).toMatchObject({ firstOpenedAt: null, lastOpenedAt: null, timesOpened: 0 });
    expect(typeof before.linkCreatedAt).toBe("string");

    const page = await readPublicQuote(link);
    expect(page).not.toBeNull();
    // The customer's page shows nothing new about opening (0008). Since 0013 it also gets two
    // yes or no facts, canApprove and approvedByShop, and nothing else.
    expect(Object.keys(page!).sort()).toEqual([
      "approvalWording",
      "approvedAt",
      "approvedByShop",
      "canApprove",
      "change",
      "depositCents",
      "fingerprint",
      "lines",
      "linkExpiresAt",
      "paymentLink",
      "shopName",
      "shopTimeZone",
      "title",
      "totalCents",
    ]);
    const once = (await quote(a, id)).opened;
    expect(once.timesOpened).toBe(1);
    expect(once.firstOpenedAt).not.toBeNull();
    expect(once.lastOpenedAt).toBe(once.firstOpenedAt);
    await readPublicQuote(link);
    const twice = (await quote(a, id)).opened;
    expect(twice.timesOpened).toBe(2);
    expect(twice.firstOpenedAt).toBe(once.firstOpenedAt);

    // A new link for the same version is the current one, and has not been opened.
    const made = await call(linksRoute, `/api/v1/quotes/${id}/links`, {
      token: a,
      params: ctx(id),
      body: {},
      headers: key(),
    });
    expect(made.status).toBe(201);
    expect((await quote(a, id)).opened).toMatchObject({ timesOpened: 0, firstOpenedAt: null });
  });

  it("a quote never sent has no link, so nothing to say", async () => {
    const made = await call(addQuote, "/api/v1/quotes", { token: a, body: { title: "Not sent" } });
    const id = (await json(made)).quote.id as string;
    expect((await quote(a, id)).opened).toBeNull();
  });

  it("the follow-up list says opened some days ago, or not opened yet", async () => {
    const opened = await sentQuote(a, "Follow up, opened");
    const unopened = await sentQuote(a, "Follow up, not opened");
    await readPublicQuote(opened.link);
    await readPublicQuote(opened.link);
    await sentDaysAgo(opened.id, 8);
    await sentDaysAgo(unopened.id, 7);
    await db.query(
      "update app.share_links set last_opened_at = now() - interval '3 days 5 hours', first_opened_at = now() - interval '4 days' where token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')",
      [opened.link],
    );
    const { followUps } = await numbers(a);
    const byId = Object.fromEntries((followUps.quotes as { id: string }[]).map((q) => [q.id, q]));
    expect(byId[opened.id]).toMatchObject({
      daysWaiting: 8,
      opened: true,
      timesOpened: 2,
      daysSinceOpened: 3,
    });
    expect(byId[unopened.id]).toMatchObject({
      daysWaiting: 7,
      opened: false,
      timesOpened: 0,
      daysSinceOpened: null,
    });
    // Shop B's list holds none of it.
    const other = await numbers(b);
    expect(JSON.stringify(other.followUps)).not.toContain(opened.id);
  });

  it("another shop cannot read the quote, so cannot see when it was opened", async () => {
    const { id, link } = await sentQuote(a, "Private opening");
    await readPublicQuote(link);
    const res = await call(getQuote, `/api/v1/quotes/${id}`, { token: b, params: ctx(id) });
    expect(res.status).toBe(404);
  });
});

describe("why a quote was lost", () => {
  it("is stored with declined and read back on the quote", async () => {
    const { id } = await sentQuote(a, "Lost on price");
    const res = await close(a, id, { outcome: "declined", lostReason: "price" });
    expect(res.status).toBe(200);
    expect((await json(res)).quote.lostReason).toBe("price");
    expect((await quote(a, id)).lostReason).toBe("price");
    const ev = await db.query<{ props: Record<string, unknown> }>(
      "select props from app.events where name = 'quote_closed_by_hand' order by occurred_at desc limit 1",
    );
    expect(ev.rows[0]!.props).toEqual({ outcome: "declined", from: "sent", lost_reason: "price" });
  });

  it("is optional", async () => {
    const { id } = await sentQuote(a, "Lost, no reason");
    expect((await close(a, id, { outcome: "declined" })).status).toBe(200);
    expect((await quote(a, id)).lostReason).toBeNull();
  });

  it("is refused (422) with any other outcome, and a code not on the list is 400", async () => {
    const { id } = await sentQuote(a, "Refused reason");
    for (const outcome of ["approved", "cancelled"]) {
      const res = await close(a, id, { outcome, lostReason: "timing" });
      expect(res.status).toBe(422);
      expect((await json(res)).error.code).toBe("lost_reason_not_declined");
    }
    const bad = await close(a, id, { outcome: "declined", lostReason: "too expensive" });
    expect(bad.status).toBe(400);
    expect((await json(bad)).error.fields).toHaveProperty("lostReason");
    // Nothing changed.
    expect((await quote(a, id)).status).toBe("sent");
  });

  it("goes when the declined quote is changed or cancelled", async () => {
    const changed = await sentQuote(a, "Changed after a no");
    expect((await close(a, changed.id, { outcome: "declined", lostReason: "timing" })).status).toBe(
      200,
    );
    const v = await call(versionsRoute, `/api/v1/quotes/${changed.id}/versions`, {
      token: a,
      params: ctx(changed.id),
      body: {},
      headers: key(),
    });
    expect(v.status).toBe(201);
    expect((await quote(a, changed.id)).lostReason).toBeNull();

    const cancelled = await sentQuote(a, "Cancelled after a no");
    expect(
      (await close(a, cancelled.id, { outcome: "declined", lostReason: "no_answer" })).status,
    ).toBe(200);
    expect((await close(a, cancelled.id, { outcome: "cancelled" })).status).toBe(200);
    expect((await quote(a, cancelled.id)).lostReason).toBeNull();
  });
});

describe("why a job ran over", () => {
  it("is written with the close-out, read back on the job, and frozen", async () => {
    // 60 + 150 = 210 quoted; 100 + 200 = 300 logged: 90 over.
    const { jobId } = await doneJob(a, "Ran over table", { Design: 100, Milling: 200 });
    const res = await closeOut(a, jobId, { overReason: "customer_changes" });
    expect(res.status).toBe(201);
    expect((await json(res)).closeout.overReason).toBe("customer_changes");
    const job = await json(
      await call(getJob, `/api/v1/jobs/${jobId}`, { token: a, params: ctx(jobId) }),
    );
    expect(job.job.closeout.overReason).toBe("customer_changes");
    // Closing again answers with the first close-out; the reason does not change.
    const again = await closeOut(a, jobId, { overReason: "rework" });
    expect(again.status).toBe(200);
    expect((await json(again)).closeout.overReason).toBe("customer_changes");
  });

  it("is optional, and a code not on the list is 400 with nothing closed", async () => {
    const { jobId } = await doneJob(a, "No reason table", { Design: 60 });
    const bad = await closeOut(a, jobId, { overReason: "the weather" });
    expect(bad.status).toBe(400);
    expect((await json(bad)).error.fields).toHaveProperty("overReason");
    const job = await json(
      await call(getJob, `/api/v1/jobs/${jobId}`, { token: a, params: ctx(jobId) }),
    );
    expect(job.job.status).toBe("done");
    const res = await closeOut(a, jobId);
    expect(res.status).toBe(201);
    expect((await json(res)).closeout.overReason).toBeNull();
  });
});

describe("where a customer came from", () => {
  it("is set when the customer is added, changed, cleared, and read back", async () => {
    const id = await newCustomer(a, { name: "Sasha Sample", source: "marketplace" });
    const got = await json(
      await call(getCustomer, `/api/v1/customers/${id}`, { token: a, params: ctx(id) }),
    );
    expect(got.customer.source).toBe("marketplace");
    const list = await json(await call(listCustomers, "/api/v1/customers?q=Sasha", { token: a }));
    expect(list.customers[0].source).toBe("marketplace");

    const changed = await call(patchCustomer, `/api/v1/customers/${id}`, {
      method: "PATCH",
      token: a,
      params: ctx(id),
      body: { source: "repeat" },
    });
    expect(changed.status).toBe(200);
    expect((await json(changed)).customer).toMatchObject({
      name: "Sasha Sample",
      source: "repeat",
    });
    // Leaving it out keeps it.
    const renamed = await call(patchCustomer, `/api/v1/customers/${id}`, {
      method: "PATCH",
      token: a,
      params: ctx(id),
      body: { name: "Sasha Sample Two" },
    });
    expect((await json(renamed)).customer.source).toBe("repeat");
    const cleared = await call(patchCustomer, `/api/v1/customers/${id}`, {
      method: "PATCH",
      token: a,
      params: ctx(id),
      body: { source: null },
    });
    expect((await json(cleared)).customer.source).toBeNull();
  });

  it("is optional, and a code not on the list is 400", async () => {
    const none = await newCustomer(a, { name: "No Source Demo" });
    const got = await json(
      await call(getCustomer, `/api/v1/customers/${none}`, { token: a, params: ctx(none) }),
    );
    expect(got.customer.source).toBeNull();
    const bad = await call(addCustomer, "/api/v1/customers", {
      token: a,
      body: { name: "Bad Source Demo", source: "my cousin" },
    });
    expect(bad.status).toBe(400);
    expect((await json(bad)).error.fields).toHaveProperty("source");
    const badPatch = await call(patchCustomer, `/api/v1/customers/${none}`, {
      method: "PATCH",
      token: a,
      params: ctx(none),
      body: { source: "radio" },
    });
    expect(badPatch.status).toBe(400);
  });

  it("another shop can neither read nor change it", async () => {
    const id = await newCustomer(a, { name: "Kept Apart Demo", source: "website" });
    const read = await call(getCustomer, `/api/v1/customers/${id}`, { token: b, params: ctx(id) });
    expect(read.status).toBe(404);
    const changed = await call(patchCustomer, `/api/v1/customers/${id}`, {
      method: "PATCH",
      token: b,
      params: ctx(id),
      body: { source: "other" },
    });
    expect(changed.status).toBe(404);
    const row = await db.query<{ source: string }>(
      "select source from app.customers where id = $1",
      [id],
    );
    expect(row.rows[0]!.source).toBe("website");
  });
});

describe("the shop numbers from these facts", () => {
  it("count lost quotes by reason, jobs over by reason, and wins by where customers came from", async () => {
    // A fresh shop, so every figure below is worked by hand.
    const c = await newShop("facts.cedar@example.com", "Cedar Demo Works");
    const word = await newCustomer(c, { name: "Word Demo", source: "word_of_mouth" });
    const web = await newCustomer(c, { name: "Web Demo", source: "website" });

    // Lost: two for price (one word of mouth), one for timing (website), one with no reason.
    for (const [title, reason, customer] of [
      ["Lost one", "price", word],
      ["Lost two", "price", null],
      ["Lost three", "timing", web],
      ["Lost four", null, null],
    ] as const) {
      const { id } = await sentQuote(c, title, customer);
      const body = reason ? { outcome: "declined", lostReason: reason } : { outcome: "declined" };
      expect((await close(c, id, body)).status).toBe(200);
    }
    // Won: two word of mouth jobs, closed. One ran 90 over (rework), one 30 under.
    const over = await doneJob(c, "Won over", { Design: 100, Milling: 200 }, word);
    expect((await closeOut(c, over.jobId, { overReason: "rework" })).status).toBe(201);
    const under = await doneJob(c, "Won under", { Design: 60, Milling: 120 }, word);
    expect((await closeOut(c, under.jobId, { overReason: "materials" })).status).toBe(201);
    // Waiting, from the website: neither won nor lost.
    await sentQuote(c, "Waiting", web);

    const n = await numbers(c);
    expect(n.lostReasons.lost).toBe(4);
    expect(n.lostReasons.lost).toBe(n.quotes.lost);
    expect(n.lostReasons.lostValueCents).toBe(4 * 61_520);
    expect(n.lostReasons.byReason.find((r: { reason: string }) => r.reason === "price")).toEqual({
      reason: "price",
      quotes: 2,
      valueCents: 123_040,
    });
    expect(
      n.lostReasons.byReason.find((r: { reason: string }) => r.reason === "timing").quotes,
    ).toBe(1);
    expect(n.lostReasons.noReason).toEqual({ quotes: 1, valueCents: 61_520 });

    expect(n.overReasons).toMatchObject({ jobs: 2, ranOver: 1, minutesOver: 90 });
    expect(n.overReasons.byReason.find((r: { reason: string }) => r.reason === "rework")).toEqual({
      reason: "rework",
      jobs: 1,
      minutesOver: 90,
    });
    // The job that ran under is not counted, though a reason was given.
    expect(
      n.overReasons.byReason.find((r: { reason: string }) => r.reason === "materials").jobs,
    ).toBe(0);

    const source = (s: string) =>
      n.sources.bySource.find((x: { source: string }) => x.source === s);
    // Word of mouth: won 2, lost 1: 67%. Website: lost 1 (the waiting one is in neither): 0%.
    expect(source("word_of_mouth")).toEqual({
      source: "word_of_mouth",
      won: 2,
      lost: 1,
      wonValueCents: 123_040,
      winRatePercent: 67,
    });
    expect(source("website")).toMatchObject({ won: 0, lost: 1, winRatePercent: 0 });
    expect(n.sources.noSource).toMatchObject({ won: 0, lost: 2, winRatePercent: 0 });

    // The existing sections are as they were.
    expect(n.quotes).toMatchObject({ won: 2, lost: 4, waiting: 1 });
    expect(n.closedJobs.jobs).toBe(2);

    // Another shop sees none of it.
    const other = await numbers(b);
    expect(
      other.lostReasons.byReason.find((r: { reason: string }) => r.reason === "timing").quotes,
    ).toBe(0);
    expect(
      other.overReasons.byReason.find((r: { reason: string }) => r.reason === "rework").jobs,
    ).toBe(0);
    expect(
      other.sources.bySource.find((x: { source: string }) => x.source === "word_of_mouth").won,
    ).toBe(0);
  });
});

describe("your data", () => {
  it("the export holds every new fact", async () => {
    const res = await call(exportRoute, "/api/v1/export", { token: a, body: {} });
    expect(res.status).toBe(200);
    const doc = await json(res);
    expect(
      doc.tables.customers.some(
        (r: { source: string | null }) => r.source === "marketplace" || r.source === "website",
      ),
    ).toBe(true);
    expect(
      doc.tables.quotes.some((r: { lost_reason: string | null }) => r.lost_reason === "price"),
    ).toBe(true);
    expect(
      doc.tables.closeouts.some(
        (r: { over_reason: string | null }) => r.over_reason === "customer_changes",
      ),
    ).toBe(true);
    const opened = doc.tables.share_links.filter(
      (r: { times_opened: number }) => r.times_opened > 0,
    );
    expect(opened.length).toBeGreaterThan(0);
    expect(opened[0]).toHaveProperty("first_opened_at");
    expect(opened[0]).toHaveProperty("last_opened_at");
    expect(doc.tables.files.every((r: object) => "job_id" in r)).toBe(true);
  });
});
