// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  GET as listChangesRoute,
  POST as startRoute,
} from "@/app/api/v1/jobs/[id]/change-orders/route";
import { POST as dropRoute } from "@/app/api/v1/jobs/[id]/change-orders/[changeId]/drop/route";
import { POST as startJobRoute } from "@/app/api/v1/jobs/route";
import { GET as getJobRoute } from "@/app/api/v1/jobs/[id]/route";
import { POST as closeOutRoute } from "@/app/api/v1/jobs/[id]/close-out/route";
import { POST as statusRoute } from "@/app/api/v1/jobs/[id]/status/route";
import { POST as timeRoute } from "@/app/api/v1/jobs/[id]/time-entries/route";
import { POST as addExpenseRoute } from "@/app/api/v1/jobs/[id]/expenses/route";
import { POST as approveRoute } from "@/app/api/v1/public/quotes/approve/route";
import { PUT as putDraft } from "@/app/api/v1/quotes/[id]/draft/route";
import { GET as getQuote } from "@/app/api/v1/quotes/[id]/route";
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
 * Changes to a job, through the routes, as the maker and the customer use
 * them: start with a reason, edit the new version, send it, approve it (or
 * drop it), and the job is measured against the right version throughout.
 */

let db: DbConnection;
let a: string; // owner of Ash
let b: string; // owner of Beech

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as any;
const ctx = (id: string, more: Record<string, string> = {}) => ({ id, ...more });
let keyCount = 0;
const key = () => ({ "idempotency-key": `change-key-${++keyCount}-${Date.now()}` });
const newId = () => crypto.randomUUID();

beforeAll(async () => {
  db = await startServer();
  a = await signIn(db, "ash.change@example.com");
  b = await signIn(db, "beech.change@example.com");
  for (const [token, shopName] of [
    [a, "Ash Change Shop"],
    [b, "Beech Change Shop"],
  ] as const) {
    const res = await call(shops, "/api/v1/shops", {
      token,
      body: { shopName, yourName: "Demo Person", timeZone: "America/New_York" },
    });
    expect(res.status).toBe(201);
    const rate = await call(putRate, "/api/v1/shop-rate", {
      method: "PUT",
      token,
      body: {
        overheadLines: [{ id: "overhead", name: "Overhead", monthlyCents: 110_000 }],
        payWantedYearCents: 5_500_000,
        weeksPerYear: 48,
        hoursPerWeek: 40,
        billablePercent: 50,
      },
    });
    expect(rate.status).toBe(200);
  }
});
afterAll(async () => {
  await stopServer(db);
});
beforeEach(() => setRateLimiterForTests(new MemoryRateLimiter()));

// ---------------------------------------------------------------------------
// Setting up
// ---------------------------------------------------------------------------

const draftBody = (title: string, patch: Record<string, unknown> = {}) => ({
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
  ...patch,
});

/** Saves the quote's draft, taking the server's price when the screen's guess was off. */
async function saveDraft(token: string, quoteId: string, body: Record<string, unknown>) {
  const save = (expectedPriceCents: number) =>
    call(putDraft, `/api/v1/quotes/${quoteId}/draft`, {
      method: "PUT",
      token,
      params: ctx(quoteId),
      body: { ...body, expectedPriceCents },
    });
  let saved = await save(1);
  if (saved.status === 409) saved = await save((await json(saved)).current.priceCents);
  expect(saved.status).toBe(200);
  return (await json(saved)).quote;
}

const newestFingerprint = async (quoteId: string) =>
  (
    await db.query<{ fingerprint: string }>(
      "select fingerprint from app.quote_versions where quote_id = $1 order by version_no desc limit 1",
      [quoteId],
    )
  ).rows[0]!.fingerprint;

/** Sends the quote's newest version. Returns the link's token. */
async function send(token: string, quoteId: string): Promise<string> {
  const res = await call(sendRoute, `/api/v1/quotes/${quoteId}/send`, {
    token,
    params: ctx(quoteId),
    body: { fingerprint: await newestFingerprint(quoteId) },
    headers: key(),
  });
  expect(res.status).toBe(201);
  return ((await json(res)).link.url as string).split("/q/")[1]!;
}

const approve = (linkToken: string, fingerprint: string, typedName = "Pat Example") =>
  call(approveRoute, "/api/v1/public/quotes/approve", {
    body: { token: linkToken, fingerprint, typedName },
  });

/** A job from a quote the customer approved through their link. */
async function aJob(token: string, title: string) {
  const made = await call(addQuote, "/api/v1/quotes", { token, body: { title } });
  expect(made.status).toBe(201);
  const quoteId = (await json(made)).quote.id as string;
  await saveDraft(token, quoteId, draftBody(title));
  const link = await send(token, quoteId);
  expect((await approve(link, await newestFingerprint(quoteId))).status).toBe(200);
  const res = await call(startJobRoute, "/api/v1/jobs", {
    token,
    body: { quoteId },
    headers: key(),
  });
  expect(res.status).toBe(201);
  return { quoteId, jobId: (await json(res)).job.id as string };
}

const startChange = (token: string, jobId: string, reason: string, headers = key()) =>
  call(startRoute, `/api/v1/jobs/${jobId}/change-orders`, {
    token,
    params: ctx(jobId),
    body: { reason },
    headers,
  });

const dropChange = (token: string, jobId: string, changeId: string, headers = key()) =>
  call(dropRoute, `/api/v1/jobs/${jobId}/change-orders/${changeId}/drop`, {
    token,
    params: ctx(jobId, { changeId }),
    body: {},
    headers,
  });

const job = async (token: string, jobId: string) => {
  const res = await call(getJobRoute, `/api/v1/jobs/${jobId}`, { token, params: ctx(jobId) });
  expect(res.status).toBe(200);
  return (await json(res)).job;
};

const quote = async (token: string, quoteId: string) => {
  const res = await call(getQuote, `/api/v1/quotes/${quoteId}`, { token, params: ctx(quoteId) });
  expect(res.status).toBe(200);
  return (await json(res)).quote;
};

const logTime = async (token: string, jobId: string, stage: string, minutes: number) => {
  const clientId = newId();
  const res = await call(timeRoute, `/api/v1/jobs/${jobId}/time-entries`, {
    token,
    params: ctx(jobId),
    body: { clientId, stage, minutes },
    headers: { "idempotency-key": clientId },
  });
  expect(res.status).toBe(201);
};

const setStatus = (token: string, jobId: string, status: string) =>
  call(statusRoute, `/api/v1/jobs/${jobId}/status`, {
    token,
    params: ctx(jobId),
    body: { status },
  });

const closeOut = (token: string, jobId: string) =>
  call(closeOutRoute, `/api/v1/jobs/${jobId}/close-out`, {
    token,
    params: ctx(jobId),
    body: {},
    headers: key(),
  });

const eventsNamed = async (name: string) =>
  (
    await db.query<{ props: Record<string, unknown> }>(
      "select props from app.events where name = $1 order by occurred_at, id",
      [name],
    )
  ).rows.map((r) => r.props);

// ---------------------------------------------------------------------------
// The whole story
// ---------------------------------------------------------------------------

describe("a change to a job, from start to approval", () => {
  it("is measured against the first version until the customer approves, then against the change everywhere", async () => {
    const { quoteId, jobId } = await aJob(a, "Walnut table");
    const before = await job(a, jobId);
    expect(before.versionNo).toBe(1);
    expect(before.changeOrders).toEqual([]);
    await logTime(a, jobId, "Design", 50);

    // Start: a reason, and a new draft version of the job's own quote.
    const started = await startChange(a, jobId, "Customer added a bench to match");
    expect(started.status).toBe(201);
    const s = await json(started);
    expect(s.quoteId).toBe(quoteId);
    expect(s.changeOrder).toMatchObject({
      state: "draft",
      versionNo: 2,
      previousVersionNo: 1,
      reason: "Customer added a bench to match",
      earlierTotalCents: before.priceCents,
      differenceCents: 0,
      decidedAt: null,
    });
    expect(s.job.versionNo).toBe(1);
    expect(s.job.priceCents).toBe(before.priceCents);
    const q = await quote(a, quoteId);
    expect(q.status).toBe("draft");
    expect(q.version).toMatchObject({ versionNo: 2, isDraft: true });
    expect(q.change).toEqual({
      jobId,
      reason: "Customer added a bench to match",
      earlierTotalCents: before.priceCents,
    });

    // The maker edits the change: one more stage of work and one more extra.
    await saveDraft(
      a,
      quoteId,
      draftBody("Walnut table", {
        labour: [
          { id: "l1", stage: "Design", minutes: 60 },
          { id: "l2", stage: "Milling", minutes: 150 },
          { id: "l3", stage: "Bench", minutes: 120 },
        ],
        extras: [
          { id: "e1", name: "Delivery", amountCents: 5000 },
          { id: "e2", name: "Bench hardware", amountCents: 3000 },
        ],
        customerLines: [
          { description: "A walnut dining table", quantity: 1, unit: "table" },
          { description: "A matching bench", quantity: 1, unit: "bench" },
        ],
      }),
    );

    // Time goes on against the first version while the change is a draft.
    await logTime(a, jobId, "Milling", 40);
    const meanwhile = await job(a, jobId);
    expect(meanwhile.versionNo).toBe(1);
    expect(meanwhile.priceCents).toBe(before.priceCents);
    expect(meanwhile.stages.map((st: { key: string }) => st.key)).toEqual(["Design", "Milling"]);
    expect(meanwhile.totals.loggedMinutes).toBe(90);

    // Close-out waits for the change.
    expect((await setStatus(a, jobId, "done")).status).toBe(200);
    const notYet = await closeOut(a, jobId);
    expect(notYet.status).toBe(409);
    expect((await json(notYet)).error.code).toBe("change_open");
    expect((await setStatus(a, jobId, "in_progress")).status).toBe(200);

    // Sent: the customer's page shows the whole new quote, the price before and the reason.
    const link = await send(a, quoteId);
    const page = (await readPublicQuote(link))!;
    const changed = await quote(a, quoteId);
    const newPrice = changed.version.result.priceCents as number;
    expect(newPrice).toBeGreaterThan(before.priceCents);
    expect(page.totalCents).toBe(newPrice);
    expect(page.change).toEqual({
      reason: "Customer added a bench to match",
      earlierTotalCents: before.priceCents,
    });
    expect(page.lines.map((l) => l.description)).toEqual([
      "A walnut dining table",
      "A matching bench",
    ]);
    expect(page.approvalWording).toContain("I accept this change to Walnut table");
    expect(page.approvalWording).not.toContain("deposit");

    // Waiting on the customer: still the first version, close-out still waits.
    const waiting = await job(a, jobId);
    expect(waiting.versionNo).toBe(1);
    expect(waiting.changeOrders[0]).toMatchObject({ state: "sent", newTotalCents: newPrice });
    expect((await setStatus(a, jobId, "done")).status).toBe(200);
    const stillWaiting = await closeOut(a, jobId);
    expect(stillWaiting.status).toBe(409);
    const waitingError = (await json(stillWaiting)).error;
    expect(waitingError.code).toBe("change_waiting");
    expect(waitingError.message).toContain("waiting on your customer");

    // The customer approves: the job moves to the change.
    const yes = await approve(link, page.fingerprint);
    expect(yes.status).toBe(200);
    expect((await json(yes)).status).toBe("approved");
    const after = await job(a, jobId);
    expect(after.versionNo).toBe(2);
    expect(after.priceCents).toBe(newPrice);
    expect(after.depositCents).toBe(before.depositCents);
    expect(after.stages.map((st: { key: string }) => st.key)).toEqual([
      "Design",
      "Milling",
      "Bench",
    ]);
    expect(after.totals.quotedMinutes).toBe(330);
    expect(after.totals.loggedMinutes).toBe(90);
    expect(after.changeOrders[0]).toMatchObject({ state: "approved" });
    expect(typeof after.changeOrders[0].decidedAt).toBe("string");
    expect(after.progress.priceCents).toBe(newPrice);
    expect((await quote(a, quoteId)).status).toBe("approved");

    // Approving again changes nothing.
    expect((await json(await approve(link, page.fingerprint, "Someone Else"))).status).toBe(
      "already_approved",
    );
    expect((await job(a, jobId)).versionNo).toBe(2);

    // Close-out now works, on the version the job closes on (for learning too).
    await logTime(a, jobId, "Bench", 100);
    const closed = await closeOut(a, jobId);
    expect(closed.status).toBe(201);
    const row = await db.query<{
      price_cents: number;
      snapshot: { rawMinutesByStage: Record<string, number> };
    }>("select price_cents, snapshot from app.closeouts where job_id = $1", [jobId]);
    expect(row.rows[0]!.price_cents).toBe(newPrice);
    expect(row.rows[0]!.snapshot.rawMinutesByStage).toEqual({
      Design: 60,
      Milling: 150,
      Bench: 120,
    });

    // The events hold numbers and short codes only: never the reason.
    const startedEvents = await eventsNamed("change_order_started");
    const approvedEvents = await eventsNamed("change_order_approved");
    expect(startedEvents.at(-1)).toEqual({
      version_no: 2,
      repriced: false,
      job_status: "in_progress",
    });
    expect(approvedEvents.at(-1)).toEqual({ version_no: 2, by_customer: true });
    const all = JSON.stringify(
      (await db.query("select props from app.events where name like 'change_order%'")).rows,
    );
    expect(all).not.toContain("bench to match");
  });

  it("a change the customer said yes to in person moves the job the same way", async () => {
    const { quoteId, jobId } = await aJob(a, "Oak shelf");
    const s = await json(await startChange(a, jobId, "Two more shelves"));
    await saveDraft(
      a,
      quoteId,
      draftBody("Oak shelf", { extras: [{ id: "e1", name: "Delivery", amountCents: 9000 }] }),
    );
    await send(a, quoteId);
    const yes = await call(closeRoute, `/api/v1/quotes/${quoteId}/close`, {
      token: a,
      params: ctx(quoteId),
      body: { outcome: "approved" },
    });
    expect(yes.status).toBe(200);
    const after = await job(a, jobId);
    expect(after.versionNo).toBe(2);
    expect(after.changeOrders[0]).toMatchObject({ id: s.changeOrder.id, state: "approved" });
    expect((await eventsNamed("change_order_approved")).at(-1)).toEqual({
      version_no: 2,
      by_customer: false,
    });
  });
});

// ---------------------------------------------------------------------------
// Dropping
// ---------------------------------------------------------------------------

describe("dropping a change", () => {
  it("a draft is deleted; the quote is approved again on the job's version", async () => {
    const { quoteId, jobId } = await aJob(a, "Cherry desk");
    const s = await json(await startChange(a, jobId, "Wider top"));
    const dropped = await dropChange(a, jobId, s.changeOrder.id);
    expect(dropped.status).toBe(200);
    const body = await json(dropped);
    expect(body.dropped).toEqual({ wasSent: false });
    expect(body.job.versionNo).toBe(1);
    expect(body.job.changeOrders).toEqual([]);
    const q = await quote(a, quoteId);
    expect(q.status).toBe("approved");
    expect(q.version).toMatchObject({ versionNo: 1, isDraft: false });
    expect(
      (await db.query("select 1 from app.quote_versions where quote_id = $1", [quoteId])).rowCount,
    ).toBe(1);
    // It is gone, so dropping it again is a plain 404.
    expect((await dropChange(a, jobId, s.changeOrder.id)).status).toBe(404);
    // A new change can start.
    expect((await startChange(a, jobId, "Narrower top")).status).toBe(201);
  });

  it("a sent one stays on record as dropped, its link stops, and it can never be approved or linked again", async () => {
    const { quoteId, jobId } = await aJob(a, "Maple bed");
    const s = await json(await startChange(a, jobId, "Add drawers"));
    await saveDraft(
      a,
      quoteId,
      draftBody("Maple bed", { extras: [{ id: "e1", name: "Delivery", amountCents: 12000 }] }),
    );
    const link = await send(a, quoteId);
    const fingerprint = (await readPublicQuote(link))!.fingerprint;

    const dropped = await dropChange(a, jobId, s.changeOrder.id);
    expect(dropped.status).toBe(200);
    const body = await json(dropped);
    expect(body.dropped).toEqual({ wasSent: true });
    expect(body.job.versionNo).toBe(1);
    expect(body.job.changeOrders).toMatchObject([{ state: "dropped", versionNo: 2 }]);
    expect(await readPublicQuote(link)).toBeNull();
    const no = await approve(link, fingerprint);
    expect(no.status).toBe(404);
    expect((await job(a, jobId)).versionNo).toBe(1);

    // The quote is approved again, on version 1; a new link is to version 1, never the dropped one.
    const q = await quote(a, quoteId);
    expect(q.status).toBe("approved");
    expect(q.version.versionNo).toBe(1);
    expect(q.earlierVersions).toMatchObject([{ versionNo: 2, dropped: true }]);
    const fresh = await call(linksRoute, `/api/v1/quotes/${quoteId}/links`, {
      token: a,
      params: ctx(quoteId),
      body: {},
      headers: key(),
    });
    expect(fresh.status).toBe(201);
    const freshToken = ((await json(fresh)).link.url as string).split("/q/")[1]!;
    const freshPage = (await readPublicQuote(freshToken))!;
    expect(freshPage.change).toBeNull();
    expect(freshPage.approvedAt).not.toBeNull();

    // Dropping it again answers the same and changes nothing.
    const again = await dropChange(a, jobId, s.changeOrder.id);
    expect(again.status).toBe(200);
    expect((await json(again)).job.changeOrders).toHaveLength(1);

    // A new change is the next version, and the list keeps both, newest first.
    const next = await json(await startChange(a, jobId, "Add a headboard"));
    expect(next.changeOrder.versionNo).toBe(3);
    const list = await call(listChangesRoute, `/api/v1/jobs/${jobId}/change-orders`, {
      token: a,
      params: ctx(jobId),
    });
    expect(list.status).toBe(200);
    expect(
      (await json(list)).changeOrders.map((c: { versionNo: number; state: string }) => [
        c.versionNo,
        c.state,
      ]),
    ).toEqual([
      [3, "draft"],
      [2, "dropped"],
    ]);
    expect((await eventsNamed("change_order_dropped")).at(-1)).toEqual({
      version_no: 2,
      was_sent: true,
    });
  });

  it("an approved change cannot be dropped", async () => {
    const { quoteId, jobId } = await aJob(a, "Ash stool");
    const s = await json(await startChange(a, jobId, "Taller legs"));
    const link = await send(a, quoteId);
    expect((await approve(link, (await readPublicQuote(link))!.fingerprint)).status).toBe(200);
    const res = await dropChange(a, jobId, s.changeOrder.id);
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("change_approved");
  });
});

// ---------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------

describe("the rules for changes", () => {
  it("one open change per job", async () => {
    const { jobId } = await aJob(a, "Elm chest");
    expect((await startChange(a, jobId, "Brass handles")).status).toBe(201);
    const second = await startChange(a, jobId, "Cedar lining");
    expect(second.status).toBe(409);
    expect((await json(second)).error.code).toBe("change_open");
    expect((await job(a, jobId)).changeOrders).toHaveLength(1);
  });

  it("a closed or cancelled job takes no change, and a job with a change waiting cannot be cancelled", async () => {
    const { jobId: cancelled } = await aJob(a, "Pine box");
    const s = await json(await startChange(a, cancelled, "Lid with a hinge"));
    const refused = await setStatus(a, cancelled, "cancelled");
    expect(refused.status).toBe(409);
    expect((await json(refused)).error.code).toBe("change_open");
    expect((await dropChange(a, cancelled, s.changeOrder.id)).status).toBe(200);
    expect((await setStatus(a, cancelled, "cancelled")).status).toBe(200);
    const late = await startChange(a, cancelled, "Too late");
    expect(late.status).toBe(409);
    expect((await json(late)).error.code).toBe("job_cancelled");

    const { jobId: closed } = await aJob(a, "Birch tray");
    expect((await setStatus(a, closed, "done")).status).toBe(200);
    expect((await closeOut(a, closed)).status).toBe(201);
    const after = await startChange(a, closed, "Too late");
    expect(after.status).toBe(409);
    expect((await json(after)).error.code).toBe("job_closed");
  });

  it("a quote with a job is not declined, cancelled or changed from the quote: it points to the job's change actions", async () => {
    const { quoteId, jobId } = await aJob(a, "Teak bench");
    await json(await startChange(a, jobId, "Longer seat"));
    await send(a, quoteId);
    for (const outcome of ["declined", "cancelled"]) {
      const res = await call(closeRoute, `/api/v1/quotes/${quoteId}/close`, {
        token: a,
        params: ctx(quoteId),
        body: { outcome },
      });
      expect(res.status, outcome).toBe(409);
      const err = (await json(res)).error;
      expect(err.code).toBe("has_job");
      expect(err.message).toContain("Change this job");
    }
    const version = await call(versionsRoute, `/api/v1/quotes/${quoteId}/versions`, {
      token: a,
      params: ctx(quoteId),
      body: {},
      headers: key(),
    });
    expect(version.status).toBe(409);
    expect((await json(version)).error.code).toBe("has_job");
    expect((await quote(a, quoteId)).status).toBe("sent");
  });

  it("asks for a reason, keeps it under 1000 letters, and needs an Idempotency-Key", async () => {
    const { jobId } = await aJob(a, "Walnut tray");
    const empty = await startChange(a, jobId, "   ");
    expect(empty.status).toBe(400);
    expect((await json(empty)).error.fields.reason).toBe("Say what changed, in a few words.");
    const long = await startChange(a, jobId, "x".repeat(1001));
    expect(long.status).toBe(400);
    const noKey = await call(startRoute, `/api/v1/jobs/${jobId}/change-orders`, {
      token: a,
      params: ctx(jobId),
      body: { reason: "Something" },
    });
    expect(noKey.status).toBe(400);
    expect((await json(noKey)).error.code).toBe("idempotency_key_needed");

    // The same key again makes the change once.
    const headers = key();
    const first = await startChange(a, jobId, "Rounded corners", headers);
    const again = await startChange(a, jobId, "Rounded corners", headers);
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect((await json(again)).changeOrder.id).toBe((await json(first)).changeOrder.id);
    expect(
      (await db.query("select 1 from app.change_orders where job_id = $1", [jobId])).rowCount,
    ).toBe(1);
  });

  it("another shop's job, or a change of another job, is a plain 404", async () => {
    const { jobId } = await aJob(a, "Oak frame");
    const s = await json(await startChange(a, jobId, "Gold leaf"));
    const { jobId: theirs } = await aJob(b, "Their frame");
    expect((await startChange(b, jobId, "Not mine")).status).toBe(404);
    expect((await dropChange(b, jobId, s.changeOrder.id)).status).toBe(404);
    expect((await dropChange(b, theirs, s.changeOrder.id)).status).toBe(404);
    const list = await call(listChangesRoute, `/api/v1/jobs/${jobId}/change-orders`, {
      token: b,
      params: ctx(jobId),
    });
    expect(list.status).toBe(404);
    expect((await job(a, jobId)).changeOrders).toHaveLength(1);
  });

  it("time and expenses can be logged while a change waits", async () => {
    const { quoteId, jobId } = await aJob(a, "Beech cabinet");
    await json(await startChange(a, jobId, "Glass doors"));
    await send(a, quoteId);
    await logTime(a, jobId, "Design", 30);
    const spent = await call(addExpenseRoute, `/api/v1/jobs/${jobId}/expenses`, {
      token: a,
      params: ctx(jobId),
      body: { kind: "material", name: "Glass", amountCents: 4000, spentOn: "2026-12-01" },
      headers: key(),
    });
    expect(spent.status).toBe(201);
    const j = await job(a, jobId);
    expect(j.versionNo).toBe(1);
    expect(j.totals).toMatchObject({ loggedMinutes: 30, materialsCents: 4000 });
  });
});
