// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as startRoute } from "@/app/api/v1/jobs/[id]/change-orders/route";
import { POST as dropRoute } from "@/app/api/v1/jobs/[id]/change-orders/[changeId]/drop/route";
import { POST as startJobRoute } from "@/app/api/v1/jobs/route";
import { POST as approveRoute } from "@/app/api/v1/public/quotes/approve/route";
import { PUT as putDraft } from "@/app/api/v1/quotes/[id]/draft/route";
import { POST as closeRoute } from "@/app/api/v1/quotes/[id]/close/route";
import { POST as sendRoute } from "@/app/api/v1/quotes/[id]/send/route";
import { POST as addQuote } from "@/app/api/v1/quotes/route";
import { PUT as putRate } from "@/app/api/v1/shop-rate/route";
import { POST as shops } from "@/app/api/v1/shops/route";
import { readPublicQuote } from "@/server/public-quote";
import { MemoryRateLimiter, setRateLimiterForTests } from "@/server/rate-limit";
import { call, signIn, startServer, stopServer } from "./harness";

/**
 * What the customer's page is told about whether approving would work, for the
 * states the app's own routes can reach: sent, marked approved by hand, a
 * change being written or sent or dropped, and a quote the shop closed.
 */

let db: DbConnection;
let owner: string;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as any;
const ctx = (id: string, more: Record<string, string> = {}) => ({ id, ...more });
let keyCount = 0;
const key = () => ({ "idempotency-key": `standing-key-${++keyCount}-${Date.now()}` });

beforeAll(async () => {
  db = await startServer();
  owner = await signIn(db, "ash.standing@example.com");
  const res = await call(shops, "/api/v1/shops", {
    token: owner,
    body: { shopName: "Ash Standing Shop", yourName: "Demo Person", timeZone: "America/New_York" },
  });
  expect(res.status).toBe(201);
  const rate = await call(putRate, "/api/v1/shop-rate", {
    method: "PUT",
    token: owner,
    body: {
      overheadLines: [{ id: "overhead", name: "Overhead", monthlyCents: 110_000 }],
      payWantedYearCents: 5_500_000,
      weeksPerYear: 48,
      hoursPerWeek: 40,
      billablePercent: 50,
    },
  });
  expect(rate.status).toBe(200);
});
afterAll(async () => {
  await stopServer(db);
});
beforeEach(() => setRateLimiterForTests(new MemoryRateLimiter()));

const draftBody = (title: string) => ({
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
  labour: [{ id: "l1", stage: "Design", minutes: 60 }],
  extras: [],
  marginPercent: 30,
  finalRounding: "none",
  depositPercent: 50,
  customerLines: [{ description: "A walnut shelf", quantity: 1, unit: "shelf" }],
});

async function saveDraft(quoteId: string, body: Record<string, unknown>) {
  const save = (expectedPriceCents: number) =>
    call(putDraft, `/api/v1/quotes/${quoteId}/draft`, {
      method: "PUT",
      token: owner,
      params: ctx(quoteId),
      body: { ...body, expectedPriceCents },
    });
  let saved = await save(1);
  if (saved.status === 409) saved = await save((await json(saved)).current.priceCents);
  expect(saved.status).toBe(200);
}

const newestFingerprint = async (quoteId: string) =>
  (
    await db.query<{ fingerprint: string }>(
      "select fingerprint from app.quote_versions where quote_id = $1 order by version_no desc limit 1",
      [quoteId],
    )
  ).rows[0]!.fingerprint;

async function send(quoteId: string): Promise<string> {
  const res = await call(sendRoute, `/api/v1/quotes/${quoteId}/send`, {
    token: owner,
    params: ctx(quoteId),
    body: { fingerprint: await newestFingerprint(quoteId) },
    headers: key(),
  });
  expect(res.status).toBe(201);
  return ((await json(res)).link.url as string).split("/q/")[1]!;
}

async function aSentQuote(title: string) {
  const made = await call(addQuote, "/api/v1/quotes", { token: owner, body: { title } });
  expect(made.status).toBe(201);
  const quoteId = (await json(made)).quote.id as string;
  await saveDraft(quoteId, draftBody(title));
  return { quoteId, link: await send(quoteId) };
}

const close = (quoteId: string, outcome: string) =>
  call(closeRoute, `/api/v1/quotes/${quoteId}/close`, {
    token: owner,
    params: ctx(quoteId),
    body: { outcome },
  });

const startJob = async (quoteId: string) => {
  const res = await call(startJobRoute, "/api/v1/jobs", {
    token: owner,
    body: { quoteId },
    headers: key(),
  });
  expect(res.status).toBe(201);
  return (await json(res)).job.id as string;
};

const startChange = async (jobId: string) => {
  const res = await call(startRoute, `/api/v1/jobs/${jobId}/change-orders`, {
    token: owner,
    params: ctx(jobId),
    body: { reason: "Customer asked for a second shelf" },
    headers: key(),
  });
  expect(res.status).toBe(201);
};

const approve = (link: string, fingerprint: string) =>
  call(approveRoute, "/api/v1/public/quotes/approve", {
    body: { token: link, fingerprint, typedName: "Pat Example" },
  });

/** What the customer's page is told about the link. */
const facts = async (link: string) => {
  const page = (await readPublicQuote(link))!;
  expect(page).not.toBeNull();
  return page;
};

describe("the customer's page and whether approving would work", () => {
  it("a sent quote: the form, nothing marked by the shop", async () => {
    const { link } = await aSentQuote("Standing sent");
    expect(await facts(link)).toMatchObject({
      approvedAt: null,
      canApprove: true,
      approvedByShop: false,
    });
  });

  it("marked approved by hand: the form stays, and the page can say the shop marked it", async () => {
    const { quoteId, link } = await aSentQuote("Standing by hand");
    expect((await close(quoteId, "approved")).status).toBe(200);
    const page = await facts(link);
    expect(page).toMatchObject({ approvedAt: null, canApprove: true, approvedByShop: true });
    // The customer's own approval still goes through, and then shows as theirs.
    expect((await approve(link, page.fingerprint)).status).toBe(200);
    expect(await facts(link)).toMatchObject({ canApprove: false, approvedByShop: false });
    expect((await facts(link)).approvedAt).not.toBeNull();
  });

  it("marked approved by hand, then a change is being written: no form, and approving is refused", async () => {
    const { quoteId, link } = await aSentQuote("Standing change draft");
    expect((await close(quoteId, "approved")).status).toBe(200);
    await startChange(await startJob(quoteId));
    const page = await facts(link);
    expect(page).toMatchObject({ approvedAt: null, canApprove: false, approvedByShop: true });
    // What the old page let the customer try, and what the database answered.
    const tried = await approve(link, page.fingerprint);
    expect(tried.status).toBe(404);
    expect(
      await db.query(
        "select 1 from app.approvals where quote_version_id in (select id from app.quote_versions where quote_id = $1)",
        [quoteId],
      ),
    ).toMatchObject({ rowCount: 0 });
  });

  it("a change that is sent, then dropped: the change can be approved while it is open, and its link is off once dropped", async () => {
    const { quoteId, link } = await aSentQuote("Standing dropped");
    expect((await close(quoteId, "approved")).status).toBe(200);
    const jobId = await startJob(quoteId);
    await startChange(jobId);
    // Sending the change turns the first link off, so the first link has no page now.
    const changeLink = await send(quoteId);
    expect(await readPublicQuote(link)).toBeNull();
    expect(await facts(changeLink)).toMatchObject({ canApprove: true, approvedByShop: false });
    const changeId = (
      await db.query<{ id: string }>("select id from app.change_orders where job_id = $1", [jobId])
    ).rows[0]!.id;
    const dropped = await call(dropRoute, `/api/v1/jobs/${jobId}/change-orders/${changeId}/drop`, {
      token: owner,
      params: ctx(jobId, { changeId }),
      body: {},
      headers: key(),
    });
    expect(dropped.status).toBe(200);
    // The dropped change's link is off.
    expect(await readPublicQuote(changeLink)).toBeNull();
  });

  it("a quote the shop declined or cancelled: its links are off, so there is no page to mislead", async () => {
    const declined = await aSentQuote("Standing declined");
    expect((await close(declined.quoteId, "declined")).status).toBe(200);
    expect(await readPublicQuote(declined.link)).toBeNull();
    const cancelled = await aSentQuote("Standing cancelled");
    expect((await close(cancelled.quoteId, "cancelled")).status).toBe(200);
    expect(await readPublicQuote(cancelled.link)).toBeNull();
  });
});
