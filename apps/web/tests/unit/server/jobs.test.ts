// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as addKind } from "@/app/api/v1/job-types/route";
import { GET as getFile } from "@/app/api/v1/files/[id]/route";
import { POST as startJobRoute, GET as listJobsRoute } from "@/app/api/v1/jobs/route";
import { GET as getJobRoute } from "@/app/api/v1/jobs/[id]/route";
import { POST as depositRoute } from "@/app/api/v1/jobs/[id]/deposit/route";
import { POST as addExpenseRoute } from "@/app/api/v1/jobs/[id]/expenses/route";
import {
  DELETE as deleteExpenseRoute,
  PATCH as patchExpenseRoute,
} from "@/app/api/v1/jobs/[id]/expenses/[expenseId]/route";
import { POST as receiptRoute } from "@/app/api/v1/jobs/[id]/receipts/route";
import { POST as statusRoute } from "@/app/api/v1/jobs/[id]/status/route";
import { POST as timeRoute } from "@/app/api/v1/jobs/[id]/time-entries/route";
import { POST as replaceRoute } from "@/app/api/v1/jobs/[id]/time-entries/[entryId]/replace/route";
import { PUT as putDraft } from "@/app/api/v1/quotes/[id]/draft/route";
import { POST as closeRoute } from "@/app/api/v1/quotes/[id]/close/route";
import { POST as sendRoute } from "@/app/api/v1/quotes/[id]/send/route";
import { POST as addQuote } from "@/app/api/v1/quotes/route";
import { POST as approveRoute } from "@/app/api/v1/public/quotes/approve/route";
import { PUT as putRate } from "@/app/api/v1/shop-rate/route";
import { POST as shops } from "@/app/api/v1/shops/route";
import { MemoryRateLimiter, setRateLimiterForTests } from "@/server/rate-limit";
import {
  MAX_RECEIPT_PHOTOS_PER_JOB,
  UNUSED_PHOTOS_PER_SWEEP,
} from "@/server/storage/receipt-limits";
import { setFileStoreForTests, type FileStore } from "@/server/storage/file-store";
import { MAX_RECEIPT_BYTES } from "@/server/storage/images";
import { call, signIn, startServer, stopServer } from "./harness";

let db: DbConnection;
let a: string; // owner of Alder
let b: string; // owner of Birch
let member: string; // a member (not owner) of Alder
let shopA: string;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as any;
const ctx = (id: string, more: Record<string, string> = {}) => ({ id, ...more });
let keyCount = 0;
const key = () => ({ "idempotency-key": `jobs-key-${++keyCount}-${Date.now()}` });

/** A made-up file store in memory, which can be told to fail. */
class MemoryStore implements FileStore {
  files = new Map<string, { bytes: Uint8Array; contentType: string }>();
  failPut = false;
  /** Writes the bytes, then fails (a half-finished write). */
  failAfterWriting = false;
  async put(path: string, bytes: Uint8Array, contentType: string) {
    if (this.failPut) throw new Error("the disk is full");
    this.files.set(path, { bytes, contentType });
    if (this.failAfterWriting) throw new Error("the disk stopped half way");
  }
  async get(path: string) {
    return this.files.get(path) ?? null;
  }
  async delete(path: string) {
    this.files.delete(path);
  }
}
const store = new MemoryStore();

// Real file headers (the first bytes are all that is looked at), padded to look like a small file.
const pad = (head: number[]) => new Uint8Array([...head, ...new Array(40).fill(7)]);
const JPEG = pad([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG = pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBP = pad([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const text = (s: string) => new TextEncoder().encode(s);
const PDF = text("%PDF-1.7\n1 0 obj\n<< >>\nendobj\n");
const SVG = text('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');

beforeAll(async () => {
  db = await startServer();
  a = await signIn(db, "alder.jobs@example.com");
  b = await signIn(db, "birch.jobs@example.com");
  member = await signIn(db, "rowan.jobs@example.com");
  for (const [token, shopName] of [
    [a, "Alder Jobs Shop"],
    [b, "Birch Jobs Shop"],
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
  const idOf = async (name: string) =>
    (await db.query<{ id: string }>("select id from app.organizations where name = $1", [name]))
      .rows[0]!.id;
  shopA = await idOf("Alder Jobs Shop");
  const rowan = (
    await db.query<{ id: string }>(
      "select id from app.users where email = 'rowan.jobs@example.com'",
    )
  ).rows[0]!.id;
  await db.query("insert into app.memberships (org_id, user_id, role) values ($1, $2, 'member')", [
    shopA,
    rowan,
  ]);
});
afterAll(async () => {
  await stopServer(db);
});
beforeEach(() => {
  setRateLimiterForTests(new MemoryRateLimiter());
  store.files.clear();
  store.failPut = false;
  store.failAfterWriting = false;
  setFileStoreForTests(store);
});
afterEach(() => setFileStoreForTests(undefined));

// ---------------------------------------------------------------------------
// Setting up approved quotes and jobs
// ---------------------------------------------------------------------------

let kindId: string;
/** The kind "Dining table" with three stages, made once for Alder. */
async function theKind(): Promise<string> {
  if (kindId) return kindId;
  const res = await call(addKind, "/api/v1/job-types", {
    token: a,
    body: { name: "Dining table", stages: ["Design", "Milling", "Finish"] },
  });
  expect(res.status).toBe(201);
  kindId = (await json(res)).jobType.id;
  return kindId;
}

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

async function sentQuote(token: string, title: string, patch: Record<string, unknown> = {}) {
  const made = await call(addQuote, "/api/v1/quotes", { token, body: { title } });
  expect(made.status).toBe(201);
  const id = (await json(made)).quote.id as string;
  const save = (expectedPriceCents?: number) =>
    call(putDraft, `/api/v1/quotes/${id}/draft`, {
      method: "PUT",
      token,
      params: ctx(id),
      body: { ...worked(title, patch), ...(expectedPriceCents ? { expectedPriceCents } : {}) },
    });
  let saved = await save();
  if (saved.status === 409) {
    // The patch changes the price: use the engine's own number, as the screen would.
    saved = await save((await json(saved)).current.priceCents);
  }
  expect(saved.status).toBe(200);
  const fp = (
    await db.query<{ fingerprint: string }>(
      "select fingerprint from app.quote_versions where quote_id = $1 order by version_no desc limit 1",
      [id],
    )
  ).rows[0]!.fingerprint;
  const res = await call(sendRoute, `/api/v1/quotes/${id}/send`, {
    token,
    params: ctx(id),
    body: { fingerprint: fp },
    headers: key(),
  });
  expect(res.status).toBe(201);
  const link = (await json(res)).link.url as string;
  return { id, fingerprint: fp, linkToken: link.split("/q/")[1]! };
}

/** An approved quote. `by` says who approved it: the customer, or the maker by hand. */
async function approvedQuote(
  token: string,
  title: string,
  by: "customer" | "hand" = "customer",
  patch: Record<string, unknown> = {},
) {
  const sent = await sentQuote(token, title, patch);
  if (by === "customer") {
    const res = await call(approveRoute, "/api/v1/public/quotes/approve", {
      body: { token: sent.linkToken, fingerprint: sent.fingerprint, typedName: "Pat Example" },
      headers: { "x-forwarded-for": `192.0.2.${(++keyCount % 200) + 1}` },
    });
    expect(res.status).toBe(200);
  } else {
    const res = await call(closeRoute, `/api/v1/quotes/${sent.id}/close`, {
      token,
      params: ctx(sent.id),
      body: { outcome: "approved" },
    });
    expect(res.status).toBe(200);
  }
  return sent.id;
}

const start = (token: string, quoteId: string, headers: object = key()) =>
  call(startJobRoute, "/api/v1/jobs", {
    token,
    body: { quoteId },
    headers: headers as Record<string, string>,
  });

/** An approved quote of the kind "Dining table", with a job started from it. */
async function aJob(token = a, title = "Walnut dining table", patch: Record<string, unknown> = {}) {
  const jobTypeId = token === a ? await theKind() : null;
  const quoteId = await approvedQuote(token, title, "customer", { jobTypeId, ...patch });
  const res = await start(token, quoteId);
  expect(res.status).toBe(201);
  const job = (await json(res)).job;
  return { quoteId, jobId: job.id as string, job };
}

const newId = () => crypto.randomUUID();

const logTime = (
  token: string,
  jobId: string,
  body: Record<string, unknown>,
  headers?: Record<string, string>,
) =>
  call(timeRoute, `/api/v1/jobs/${jobId}/time-entries`, {
    token,
    params: ctx(jobId),
    body,
    headers: headers ?? { "idempotency-key": String(body.clientId) },
  });

const typed = (stage: string, minutes: number, extra: Record<string, unknown> = {}) => ({
  clientId: newId(),
  stage,
  minutes,
  ...extra,
});

const fix = (
  token: string,
  jobId: string,
  entryId: string,
  body: Record<string, unknown>,
  headers: object = key(),
) =>
  call(replaceRoute, `/api/v1/jobs/${jobId}/time-entries/${entryId}/replace`, {
    token,
    params: ctx(jobId, { entryId }),
    body,
    headers: headers as Record<string, string>,
  });

const detail = async (token: string, jobId: string) => {
  const res = await call(getJobRoute, `/api/v1/jobs/${jobId}`, { token, params: ctx(jobId) });
  expect(res.status).toBe(200);
  return (await json(res)).job;
};

const expense = (
  token: string,
  jobId: string,
  body: Record<string, unknown>,
  headers: object = key(),
) =>
  call(addExpenseRoute, `/api/v1/jobs/${jobId}/expenses`, {
    token,
    params: ctx(jobId),
    body,
    headers: headers as Record<string, string>,
  });

const lumber = (extra: Record<string, unknown> = {}) => ({
  kind: "material",
  name: "Walnut boards",
  amountCents: 24_500,
  spentOn: "2026-12-01",
  ...extra,
});

const upload = (
  token: string,
  jobId: string,
  bytes: Uint8Array,
  contentType = "application/octet-stream",
) =>
  call(receiptRoute, `/api/v1/jobs/${jobId}/receipts`, {
    token,
    params: ctx(jobId),
    bytes,
    headers: { "content-type": contentType },
  });

const count = async (sql: string, params: unknown[] = []) =>
  (await db.query<{ n: number }>(`select count(*)::int as n from ${sql}`, params)).rows[0]!.n;

async function snapshot() {
  return {
    jobs: await count("app.jobs"),
    entries: await count("app.time_entries"),
    replaced: await count("app.time_entries where replaced_by_id is not null"),
    expenses: await count("app.expenses"),
    files: await count("app.files"),
    stored: store.files.size,
    events: await count("app.events"),
    deposit: await count("app.jobs where deposit_received_at is not null"),
    status: (await db.query("select id, status from app.jobs order by id")).rows,
  };
}

// ---------------------------------------------------------------------------

describe("starting a job", () => {
  it("makes the job from the version the customer approved, with its deposit", async () => {
    const quoteId = await approvedQuote(a, "Approved by customer");
    const res = await start(a, quoteId);
    expect(res.status).toBe(201);
    const { job } = await json(res);
    expect(job).toMatchObject({
      quoteId,
      title: "Approved by customer",
      status: "open",
      priceCents: 61520,
      depositCents: 30760,
      depositReceivedAt: null,
      customerName: null,
    });
    const row = await db.query<{ quote_version_id: string; deposit_cents: number }>(
      "select quote_version_id, deposit_cents from app.jobs where id = $1",
      [job.id],
    );
    const approval = await db.query<{ quote_version_id: string }>(
      "select a.quote_version_id from app.approvals a join app.quote_versions v on v.id = a.quote_version_id where v.quote_id = $1",
      [quoteId],
    );
    expect(row.rows[0]!.quote_version_id).toBe(approval.rows[0]!.quote_version_id);
    expect(Number(row.rows[0]!.deposit_cents)).toBe(30760);
  });

  it("uses the newest sent version for a quote the maker marked approved by hand", async () => {
    const quoteId = await approvedQuote(a, "Approved by hand", "hand");
    expect(
      await count(
        "app.approvals a join app.quote_versions v on v.id = a.quote_version_id where v.quote_id = $1",
        [quoteId],
      ),
    ).toBe(0);
    const res = await start(a, quoteId);
    expect(res.status).toBe(201);
    const jobId = (await json(res)).job.id;
    const row = await db.query<{ quote_version_id: string }>(
      "select quote_version_id from app.jobs where id = $1",
      [jobId],
    );
    const newest = await db.query<{ id: string }>(
      "select id from app.quote_versions where quote_id = $1 and sent_at is not null order by version_no desc limit 1",
      [quoteId],
    );
    expect(row.rows[0]!.quote_version_id).toBe(newest.rows[0]!.id);
  });

  it("refuses a quote that is not approved, in plain words", async () => {
    const sent = await sentQuote(a, "Only sent");
    const res = await start(a, sent.id);
    expect(res.status).toBe(409);
    expect((await json(res)).error).toEqual({
      code: "not_approved",
      message: "This quote is not approved yet. A job starts once your customer says yes.",
    });
    const made = await call(addQuote, "/api/v1/quotes", { token: a, body: { title: "A draft" } });
    const draftId = (await json(made)).quote.id;
    expect((await start(a, draftId)).status).toBe(409);
    expect(await count("app.jobs where quote_id = $1", [sent.id])).toBe(0);
  });

  it("answers 409 with the existing job's id when there already is one", async () => {
    const { quoteId, jobId } = await aJob(a, "Twice");
    const res = await start(a, quoteId);
    expect(res.status).toBe(409);
    const body = await json(res);
    expect(body.error.code).toBe("job_exists");
    expect(body.jobId).toBe(jobId);
    expect(await count("app.jobs where quote_id = $1", [quoteId])).toBe(1);
  });

  it("makes one job for a repeated key, and needs a key", async () => {
    const quoteId = await approvedQuote(a, "Keyed");
    const headers = key();
    const first = await start(a, quoteId, headers);
    const again = await start(a, quoteId, headers);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect((await json(again)).job.id).toBe((await json(first)).job.id);
    const noKey = await call(startJobRoute, "/api/v1/jobs", { token: a, body: { quoteId } });
    expect(noKey.status).toBe(400);
    expect((await json(noKey)).error.code).toBe("idempotency_key_needed");
    expect(await count("app.jobs where quote_id = $1", [quoteId])).toBe(1);
  });

  it("makes jobs from nothing but real, own, approved quotes", async () => {
    const birchQuote = await approvedQuote(b, "Birch table");
    const before = await snapshot();
    expect((await start(a, birchQuote)).status).toBe(404);
    expect((await start(a, newId())).status).toBe(404);
    const bad = await call(startJobRoute, "/api/v1/jobs", {
      token: a,
      body: { quoteId: "nope" },
      headers: key(),
    });
    expect(bad.status).toBe(400);
    expect(
      (await call(startJobRoute, "/api/v1/jobs", { body: { quoteId: birchQuote } })).status,
    ).toBe(401);
    expect(await snapshot()).toEqual(before);
  });

  it("lets any member of the shop start one", async () => {
    const quoteId = await approvedQuote(a, "Member starts it");
    expect((await start(member, quoteId)).status).toBe(201);
  });
});

describe("the job screen's numbers", () => {
  it("lists the kind's stages in order, then a quoted stage the kind lacks", async () => {
    const { jobId } = await aJob(a, "Stages", {
      labour: [
        { id: "l1", stage: "Milling", minutes: 90 },
        { id: "l2", stage: "Sanding", minutes: 45 },
        { id: "l3", stage: "Milling", minutes: 30 },
      ],
    });
    const job = await detail(a, jobId);
    expect(job.stages).toEqual([
      { key: "Design", quotedMinutes: 0, loggedMinutes: 0 },
      { key: "Milling", quotedMinutes: 120, loggedMinutes: 0 },
      { key: "Finish", quotedMinutes: 0, loggedMinutes: 0 },
      { key: "Sanding", quotedMinutes: 45, loggedMinutes: 0 },
    ]);
    expect(job.totals).toMatchObject({ quotedMinutes: 165, loggedMinutes: 0 });
  });

  it("gives a quote with no kind and no labour one stage, Work", async () => {
    const { jobId } = await aJob(b, "No kind", { labour: [], expectedPriceCents: 26_000 });
    const job = await detail(b, jobId);
    expect(job.stages.map((s: { key: string }) => s.key)).toEqual(["Work"]);
  });

  it("counts logged time by stage without replaced entries, newest first, and totals expenses", async () => {
    const { jobId } = await aJob(a, "Totals");
    const first = typed("Design", 40);
    const second = typed("Milling", 100);
    expect((await logTime(a, jobId, first)).status).toBe(201);
    expect((await logTime(a, jobId, second)).status).toBe(201);
    const firstId = (
      await db.query<{ id: string }>("select id from app.time_entries where client_id = $1", [
        first.clientId,
      ])
    ).rows[0]!.id;
    expect((await fix(a, jobId, firstId, typed("Design", 25))).status).toBe(201);
    expect((await expense(a, jobId, lumber())).status).toBe(201);
    expect((await expense(a, jobId, lumber({ name: "Glue", amountCents: 1_250 }))).status).toBe(
      201,
    );
    expect(
      (await expense(a, jobId, lumber({ kind: "extra", name: "Delivery", amountCents: 3_000 })))
        .status,
    ).toBe(201);
    const job = await detail(a, jobId);
    expect(job.stages).toEqual([
      { key: "Design", quotedMinutes: 60, loggedMinutes: 25 },
      { key: "Milling", quotedMinutes: 150, loggedMinutes: 100 },
      { key: "Finish", quotedMinutes: 0, loggedMinutes: 0 },
    ]);
    expect(job.totals).toEqual({
      quotedMinutes: 210,
      loggedMinutes: 125,
      materialsCents: 25_750,
      extrasCents: 3_000,
    });
    expect(job.entries).toHaveLength(3);
    const replaced = job.entries.filter((e: { replacedById: string | null }) => e.replacedById);
    expect(replaced).toHaveLength(1);
    expect(replaced[0].id).toBe(firstId);
    expect(job.entries.filter((e: { fixesAnother: boolean }) => e.fixesAnother)).toHaveLength(1);
    expect(job.expenses).toHaveLength(3);
    expect(job.paymentLink).toBeNull();
  });

  it("shows the shop's payment link when it set one", async () => {
    await db.query(
      "update app.organizations set payment_link = 'https://pay.example.com/alder' where id = $1",
      [shopA],
    );
    try {
      const { jobId } = await aJob(a, "With a link");
      expect((await detail(a, jobId)).paymentLink).toBe("https://pay.example.com/alder");
    } finally {
      await db.query("update app.organizations set payment_link = null where id = $1", [shopA]);
    }
  });

  it("lists jobs in groups with title, customer, price and minutes logged", async () => {
    const one = await aJob(a, "Group: working");
    await aJob(a, "Group: waiting");
    const three = await aJob(a, "Group: finished");
    const four = await aJob(a, "Group: dropped");
    expect((await logTime(a, one.jobId, typed("Design", 30))).status).toBe(201);
    expect((await logTime(a, three.jobId, typed("Design", 20))).status).toBe(201);
    for (const [jobId, status] of [
      [three.jobId, "done"],
      [four.jobId, "cancelled"],
    ] as const) {
      const res = await call(statusRoute, `/api/v1/jobs/${jobId}/status`, {
        token: a,
        params: ctx(jobId),
        body: { status },
      });
      expect(res.status).toBe(200);
    }
    const res = await call(listJobsRoute, "/api/v1/jobs", { token: a });
    expect(res.status).toBe(200);
    const { jobs } = await json(res);
    const by = (group: string, title: string) =>
      jobs[group].find((j: { title: string }) => j.title === title);
    expect(by("inProgress", "Group: working")).toMatchObject({
      id: one.jobId,
      status: "in_progress",
      priceCents: 61520,
      loggedMinutes: 30,
      customerName: null,
    });
    expect(by("readyToWork", "Group: waiting")).toMatchObject({ status: "open", loggedMinutes: 0 });
    expect(by("done", "Group: finished")).toMatchObject({ loggedMinutes: 20 });
    expect(by("cancelled", "Group: dropped")).toBeTruthy();
    expect(Object.keys(jobs).sort()).toEqual([
      "cancelled",
      "closed",
      "done",
      "inProgress",
      "readyToWork",
    ]);
    // Another shop sees none of them.
    const other = await json(await call(listJobsRoute, "/api/v1/jobs", { token: b }));
    const titles = Object.values<{ title: string }[]>(other.jobs)
      .flat()
      .map((j) => j.title);
    expect(titles.some((t) => t.startsWith("Group:"))).toBe(false);
  });
});

describe("logging time", () => {
  it("saves a timer entry, moves the job to in progress, and records an event without text", async () => {
    const { jobId } = await aJob();
    const body = typed("Milling", 90, {
      startedAt: "2026-03-02T14:00:00.000Z",
      endedAt: "2026-03-02T15:30:00.000Z",
    });
    const res = await logTime(a, jobId, body);
    expect(res.status).toBe(201);
    const { entry } = await json(res);
    expect(entry).toMatchObject({
      stage: "Milling",
      minutes: 90,
      startedAt: "2026-03-02T14:00:00.000Z",
      endedAt: "2026-03-02T15:30:00.000Z",
      note: null,
      replacedById: null,
    });
    const row = await db.query<{ client_id: string; logged_by: string | null; org_id: string }>(
      "select client_id, logged_by, org_id from app.time_entries where id = $1",
      [entry.id],
    );
    expect(row.rows[0]).toMatchObject({ client_id: body.clientId, org_id: shopA });
    expect(row.rows[0]!.logged_by).not.toBeNull();
    expect((await detail(a, jobId)).status).toBe("in_progress");
    const ev = await db.query<{ props: unknown }>(
      "select props from app.events where org_id = $1 and name = 'time_logged' order by occurred_at desc limit 1",
      [shopA],
    );
    expect(ev.rows[0]!.props).toEqual({ minutes: 90, with_timer: true });
  });

  it("saves a typed entry with a note and no times", async () => {
    const { jobId } = await aJob();
    const res = await logTime(a, jobId, typed("Design", 45, { note: "  Sketched the legs  " }));
    expect(res.status).toBe(201);
    expect((await json(res)).entry).toMatchObject({
      minutes: 45,
      startedAt: null,
      endedAt: null,
      note: "Sketched the legs",
    });
    const ev = await db.query<{ props: unknown }>(
      "select props from app.events where org_id = $1 and name = 'time_logged' order by occurred_at desc limit 1",
      [shopA],
    );
    expect(ev.rows[0]!.props).toEqual({ minutes: 45, with_timer: false });
  });

  it("lets a member who is not an owner log time", async () => {
    const { jobId } = await aJob();
    const res = await logTime(member, jobId, typed("Finish", 15));
    expect(res.status).toBe(201);
    const who = await db.query<{ email: string }>(
      "select u.email from app.time_entries t join app.users u on u.id = t.logged_by where t.id = $1",
      [(await json(res)).entry.id],
    );
    expect(who.rows[0]!.email).toBe("rowan.jobs@example.com");
  });

  it("answers a resend of a stored clientId with the first row, under the same key or a new one", async () => {
    const { jobId } = await aJob();
    const body = typed("Design", 30);
    const first = await logTime(a, jobId, body);
    expect(first.status).toBe(201);
    const entryId = (await json(first)).entry.id;

    const sameKey = await logTime(a, jobId, body);
    expect(sameKey.status).toBe(201);
    expect(sameKey.headers.get("idempotent-replayed")).toBe("true");
    expect((await json(sameKey)).entry.id).toBe(entryId);

    // The stored key was cleaned up, so the wrapper has nothing to replay: the route finds the
    // entry by its clientId and answers success with the first row.
    await db.query("delete from app.idempotency_keys where key = $1", [body.clientId]);
    const cleaned = await logTime(a, jobId, body);
    expect(cleaned.status).toBe(200);
    expect(cleaned.headers.get("idempotent-replayed")).toBeNull();
    expect((await json(cleaned)).entry.id).toBe(entryId);

    // A key that is not the clientId is refused, as the contract says.
    const newKey = await logTime(a, jobId, body, key() as Record<string, string>);
    expect(newKey.status).toBe(400);
    expect(await count("app.time_entries where client_id = $1", [body.clientId])).toBe(1);
    expect((await detail(a, jobId)).totals.loggedMinutes).toBe(30);
  });

  it("still counts a resend as sent after the job is closed", async () => {
    const { jobId } = await aJob();
    const body = typed("Design", 30);
    expect((await logTime(a, jobId, body)).status).toBe(201);
    await db.query("update app.jobs set status = 'closed' where id = $1", [jobId]);
    await db.query("delete from app.idempotency_keys where key = $1", [body.clientId]);
    const again = await logTime(a, jobId, body);
    expect(again.status).toBe(200);
    // A new entry on the closed job is refused, in plain words.
    const late = await logTime(a, jobId, typed("Design", 5));
    expect(late.status).toBe(409);
    expect((await json(late)).error).toEqual({
      code: "job_closed",
      message: "This job is closed, so no more time can be added.",
    });
  });

  it("refuses a key that is not the entry's id", async () => {
    const { jobId } = await aJob();
    const res = await logTime(a, jobId, typed("Design", 10), key() as Record<string, string>);
    expect(res.status).toBe(400);
    expect((await json(res)).error.message).toBe(
      "This entry's key does not match its id, so it was not saved.",
    );
    const noKey = await call(timeRoute, `/api/v1/jobs/${jobId}/time-entries`, {
      token: a,
      params: ctx(jobId),
      body: typed("Design", 10),
    });
    expect(noKey.status).toBe(400);
    expect((await json(noKey)).error.code).toBe("idempotency_key_needed");
    expect(await count("app.time_entries where job_id = $1", [jobId])).toBe(0);
  });

  it("refuses a stage that is not one of the job's, and minutes out of range", async () => {
    const { jobId } = await aJob();
    const wrong = await logTime(a, jobId, typed("Upholstery", 10));
    expect(wrong.status).toBe(400);
    expect((await json(wrong)).error.message).toBe(
      "That is not one of this job's stages. Pick one from the list.",
    );
    for (const minutes of [0, -5, 10_081, 1.5, "30"]) {
      const res = await logTime(a, jobId, typed("Design", minutes as number));
      expect(res.status, String(minutes)).toBe(400);
      expect((await json(res)).error.message).toBe(
        "Minutes must be a whole number from 1 to 10080.",
      );
    }
    expect((await logTime(a, jobId, typed("Design", 10_080))).status).toBe(201);
    expect((await logTime(a, jobId, typed("", 10))).status).toBe(400);
    expect((await logTime(a, jobId, typed("x".repeat(41), 10))).status).toBe(400);
    expect(
      (await logTime(a, jobId, { ...typed("Design", 10), startedAt: "2026-03-02T14:00:00.000Z" }))
        .status,
    ).toBe(400);
    expect(
      (
        await logTime(a, jobId, {
          ...typed("Design", 10),
          startedAt: "2026-03-02T15:00:00.000Z",
          endedAt: "2026-03-02T14:00:00.000Z",
        })
      ).status,
    ).toBe(400);
    expect(
      (await logTime(a, jobId, { ...typed("Design", 10), clientId: "not-an-id" })).status,
    ).toBe(400);
    expect(await count("app.time_entries where job_id = $1", [jobId])).toBe(1);
  });

  it("takes no time on a closed or cancelled job, and says why", async () => {
    const cancelled = await aJob(a, "To cancel");
    const done = await call(statusRoute, `/api/v1/jobs/${cancelled.jobId}/status`, {
      token: a,
      params: ctx(cancelled.jobId),
      body: { status: "cancelled" },
    });
    expect(done.status).toBe(200);
    const res = await logTime(a, cancelled.jobId, typed("Design", 10));
    expect(res.status).toBe(409);
    expect((await json(res)).error).toEqual({
      code: "job_cancelled",
      message: "This job was cancelled, so no more time can be added.",
    });
    const closed = await aJob(a, "To close");
    await db.query("update app.jobs set status = 'closed' where id = $1", [closed.jobId]);
    expect((await logTime(a, closed.jobId, typed("Design", 10))).status).toBe(409);
  });

  it("still takes time on a job marked done", async () => {
    const { jobId } = await aJob();
    await call(statusRoute, `/api/v1/jobs/${jobId}/status`, {
      token: a,
      params: ctx(jobId),
      body: { status: "done" },
    });
    expect((await logTime(a, jobId, typed("Finish", 10))).status).toBe(201);
    expect((await detail(a, jobId)).status).toBe("done");
  });

  it("answers 404 for another shop's job, or one that is not there, and changes nothing", async () => {
    const mine = await aJob(a, "Mine");
    const theirs = await aJob(b, "Theirs");
    const before = await snapshot();
    expect((await logTime(a, theirs.jobId, typed("Design", 10))).status).toBe(404);
    expect((await logTime(b, mine.jobId, typed("Design", 10))).status).toBe(404);
    expect((await logTime(a, newId(), typed("Design", 10))).status).toBe(404);
    expect((await logTime(a, "nope", typed("Design", 10))).status).toBe(404);
    expect(await snapshot()).toEqual(before);
  });

  it("refuses a clientId that was saved on another job", async () => {
    const one = await aJob(a, "First job");
    const two = await aJob(a, "Second job");
    const body = typed("Design", 10);
    expect((await logTime(a, one.jobId, body)).status).toBe(201);
    await db.query("delete from app.idempotency_keys where key = $1", [body.clientId]);
    const res = await logTime(a, two.jobId, body);
    expect(res.status).toBe(409);
    expect(await count("app.time_entries where job_id = $1", [two.jobId])).toBe(0);
  });
});

describe("an entry saved on a shared phone says whose it is", () => {
  // The phone's outbox sends who saved each entry (X-Benchbook-Person and X-Benchbook-Shop).
  // Someone else signed in now must never have it logged as theirs, or refused for good.
  const userId = async (email: string) =>
    (await db.query<{ id: string }>("select id from app.users where email = $1", [email])).rows[0]!
      .id;
  const writtenBy = async (email: string, shopId = shopA) => ({
    "x-benchbook-person": await userId(email),
    "x-benchbook-shop": shopId,
  });
  const withKey = (body: Record<string, unknown>, more: Record<string, string>) => ({
    "idempotency-key": String(body.clientId),
    ...more,
  });
  const OTHER = {
    code: "other_person",
    message:
      "This was saved on this phone by someone else. It stays on the phone until they sign in.",
  };

  it("refuses it under another person of the same shop, logs nothing, and takes it from its owner", async () => {
    const { jobId } = await aJob();
    const body = typed("Design", 25);
    const alder = await writtenBy("alder.jobs@example.com");
    const asRowan = await logTime(member, jobId, body, withKey(body, alder));
    expect(asRowan.status).toBe(409);
    expect((await json(asRowan)).error).toEqual(OTHER);
    expect(await count("app.time_entries where client_id = $1", [body.clientId])).toBe(0);
    expect(await count("app.idempotency_keys where key = $1", [String(body.clientId)])).toBe(0);

    const asAlder = await logTime(a, jobId, body, withKey(body, alder));
    expect(asAlder.status).toBe(201);
    const who = await db.query<{ email: string }>(
      "select u.email from app.time_entries t join app.users u on u.id = t.logged_by where t.client_id = $1",
      [body.clientId],
    );
    expect(who.rows.map((r) => r.email)).toEqual(["alder.jobs@example.com"]);
  });

  it("checks whose it is before replaying a stored key, so a resend under someone else stays waiting", async () => {
    const { jobId } = await aJob();
    const body = typed("Design", 20);
    const alder = await writtenBy("alder.jobs@example.com");
    expect((await logTime(a, jobId, body, withKey(body, alder))).status).toBe(201);
    // The answer was lost on the phone; someone else signed in before it was sent again.
    const again = await logTime(member, jobId, body, withKey(body, alder));
    expect(again.status).toBe(409);
    expect((await json(again)).error.code).toBe("other_person");
    // Its owner's resend is still the first answer, exactly once.
    const owner = await logTime(a, jobId, body, withKey(body, alder));
    expect(owner.status).toBe(201);
    expect(owner.headers.get("idempotent-replayed")).toBe("true");
    expect(await count("app.time_entries where client_id = $1", [body.clientId])).toBe(1);
  });

  it("refuses it under a person of another shop with the same code, not a 404 that would drop it", async () => {
    const { jobId } = await aJob();
    const body = typed("Design", 10);
    const res = await logTime(
      b,
      jobId,
      body,
      withKey(body, await writtenBy("alder.jobs@example.com")),
    );
    expect(res.status).toBe(409);
    expect((await json(res)).error).toEqual(OTHER);
  });

  it("refuses it when it was saved for another shop than the signed-in person's", async () => {
    const { jobId } = await aJob();
    const body = typed("Design", 10);
    const elsewhere = await writtenBy("alder.jobs@example.com", newId());
    const res = await logTime(a, jobId, body, withKey(body, elsewhere));
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("other_person");
    expect(await count("app.time_entries where client_id = $1", [body.clientId])).toBe(0);
  });

  it("takes an entry saved before phones said whose it was, as before", async () => {
    const { jobId } = await aJob();
    const res = await logTime(member, jobId, typed("Design", 5));
    expect(res.status).toBe(201);
  });

  it("still answers 401 first when nobody is signed in", async () => {
    const { jobId } = await aJob();
    const body = typed("Design", 5);
    const res = await call(timeRoute, `/api/v1/jobs/${jobId}/time-entries`, {
      params: ctx(jobId),
      body,
      headers: withKey(body, await writtenBy("alder.jobs@example.com")),
    });
    expect(res.status).toBe(401);
  });

  it("the job list answers only the person it was asked for", async () => {
    const alder = await writtenBy("alder.jobs@example.com");
    const mine = await call(listJobsRoute, "/api/v1/jobs", { token: a, headers: alder });
    expect(mine.status).toBe(200);
    const theirs = await call(listJobsRoute, "/api/v1/jobs", { token: member, headers: alder });
    expect(theirs.status).toBe(409);
    expect((await json(theirs)).error).toEqual(OTHER);
    const otherShop = await call(listJobsRoute, "/api/v1/jobs", { token: b, headers: alder });
    expect(otherShop.status).toBe(409);
  });
});

describe("fixing an entry", () => {
  const entryIdOf = async (clientId: string) =>
    (
      await db.query<{ id: string }>("select id from app.time_entries where client_id = $1", [
        clientId,
      ])
    ).rows[0]!.id;

  it("adds the correction and marks the old entry replaced, in one go", async () => {
    const { jobId } = await aJob();
    const wrong = typed("Design", 90, { note: "Too much" });
    expect((await logTime(a, jobId, wrong)).status).toBe(201);
    const oldId = await entryIdOf(wrong.clientId);
    const res = await fix(a, jobId, oldId, typed("Milling", 75, { note: "Was milling" }));
    expect(res.status).toBe(201);
    const { entry } = await json(res);
    expect(entry).toMatchObject({
      stage: "Milling",
      minutes: 75,
      note: "Was milling",
      fixesAnother: true,
    });
    const old = await db.query<{
      replaced_by_id: string;
      replaced_at: Date | null;
      minutes: number;
    }>("select replaced_by_id, replaced_at, minutes from app.time_entries where id = $1", [oldId]);
    expect(old.rows[0]!.replaced_by_id).toBe(entry.id);
    expect(old.rows[0]!.replaced_at).not.toBeNull();
    expect(old.rows[0]!.minutes).toBe(90); // the old one is never changed
    const job = await detail(a, jobId);
    expect(job.totals.loggedMinutes).toBe(75);
    const ev = await db.query<{ props: unknown }>(
      "select props from app.events where org_id = $1 and name = 'time_corrected' order by occurred_at desc limit 1",
      [shopA],
    );
    expect(ev.rows[0]!.props).toEqual({ minutes: 75, removed: false });
  });

  it("takes a mistaken entry out with 0 minutes, which no other route allows", async () => {
    const { jobId } = await aJob();
    const wrong = typed("Design", 90);
    await logTime(a, jobId, wrong);
    const oldId = await entryIdOf(wrong.clientId);
    const res = await fix(a, jobId, oldId, typed("Design", 0));
    expect(res.status).toBe(201);
    const zero = (await json(res)).entry;
    expect(zero.minutes).toBe(0);
    expect((await detail(a, jobId)).totals.loggedMinutes).toBe(0);
    const ev = await db.query<{ props: unknown }>(
      "select props from app.events where org_id = $1 and name = 'time_corrected' order by occurred_at desc limit 1",
      [shopA],
    );
    expect(ev.rows[0]!.props).toEqual({ minutes: 0, removed: true });
    // Zero is only for corrections.
    expect((await logTime(a, jobId, typed("Design", 0))).status).toBe(400);
    expect((await fix(a, jobId, zero.id, typed("Design", -1))).status).toBe(400);
    expect((await fix(a, jobId, zero.id, typed("Design", 10_081))).status).toBe(400);
  });

  it("refuses to fix an entry twice, and fixes the newer one instead", async () => {
    const { jobId } = await aJob();
    const wrong = typed("Design", 90);
    await logTime(a, jobId, wrong);
    const oldId = await entryIdOf(wrong.clientId);
    const once = await fix(a, jobId, oldId, typed("Design", 60));
    expect(once.status).toBe(201);
    const twice = await fix(a, jobId, oldId, typed("Design", 50));
    expect(twice.status).toBe(409);
    expect((await json(twice)).error.code).toBe("already_replaced");
    const newer = await fix(a, jobId, (await json(once)).entry.id, typed("Design", 55));
    expect(newer.status).toBe(201);
    expect((await detail(a, jobId)).totals.loggedMinutes).toBe(55);
    expect(await count("app.time_entries where job_id = $1", [jobId])).toBe(3);
  });

  it("answers a resend of the same correction with the first one", async () => {
    const { jobId } = await aJob();
    const wrong = typed("Design", 90);
    await logTime(a, jobId, wrong);
    const oldId = await entryIdOf(wrong.clientId);
    const body = typed("Design", 60);
    const headers = key();
    const first = await fix(a, jobId, oldId, body, headers);
    const same = await fix(a, jobId, oldId, body, headers);
    expect(same.headers.get("idempotent-replayed")).toBe("true");
    const other = await fix(a, jobId, oldId, body);
    expect(other.status).toBe(200);
    expect((await json(other)).entry.id).toBe((await json(first)).entry.id);
    expect(await count("app.time_entries where job_id = $1", [jobId])).toBe(2);
  });

  it("refuses an entry of another job, a bad stage, a closed job and another shop", async () => {
    const one = await aJob(a, "Fix one");
    const two = await aJob(a, "Fix two");
    const other = typed("Design", 20);
    await logTime(a, two.jobId, other);
    const otherId = await entryIdOf(other.clientId);
    const mine = typed("Design", 20);
    await logTime(a, one.jobId, mine);
    const mineId = await entryIdOf(mine.clientId);
    const theirs = await aJob(b, "Birch fix");
    const birchEntry = typed("Design", 20);
    await logTime(b, theirs.jobId, birchEntry);
    const birchId = await entryIdOf(birchEntry.clientId);

    const before = await snapshot();
    expect((await fix(a, one.jobId, otherId, typed("Design", 5))).status).toBe(404);
    expect((await fix(a, one.jobId, newId(), typed("Design", 5))).status).toBe(404);
    expect((await fix(a, one.jobId, "nope", typed("Design", 5))).status).toBe(404);
    expect((await fix(a, one.jobId, birchId, typed("Design", 5))).status).toBe(404);
    expect((await fix(a, theirs.jobId, birchId, typed("Design", 5))).status).toBe(404);
    expect((await fix(b, one.jobId, mineId, typed("Design", 5))).status).toBe(404);
    const badStage = await fix(a, one.jobId, mineId, typed("Upholstery", 5));
    expect(badStage.status).toBe(400);
    expect(await snapshot()).toEqual(before);

    await db.query("update app.jobs set status = 'closed' where id = $1", [one.jobId]);
    expect((await fix(a, one.jobId, mineId, typed("Design", 5))).status).toBe(409);
  });

  it("never lets the app change or delete an entry any other way", async () => {
    const { jobId } = await aJob();
    const body = typed("Design", 30);
    await logTime(a, jobId, body);
    // Straight through the restricted role, the way the app connects: no update of minutes, no delete.
    const { withUser } = await import("@benchbook/db");
    const { getDb } = await import("@/server/db");
    const userId = (
      await db.query<{ id: string }>(
        "select id from app.users where email = 'alder.jobs@example.com'",
      )
    ).rows[0]!.id;
    const app = await getDb();
    await expect(
      withUser(app, userId, (tx) =>
        tx.query("update app.time_entries set minutes = 1 where client_id = $1", [body.clientId]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      withUser(app, userId, (tx) =>
        tx.query("delete from app.time_entries where client_id = $1", [body.clientId]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    expect(
      await count("app.time_entries where client_id = $1 and minutes = 30", [body.clientId]),
    ).toBe(1);
  });
});

describe("expenses", () => {
  it("adds, changes and removes an expense, and records plain events", async () => {
    const { jobId } = await aJob();
    const made = await expense(a, jobId, lumber({ name: "  Walnut boards  " }));
    expect(made.status).toBe(201);
    const { expense: e } = await json(made);
    expect(e).toEqual({
      id: expect.any(String),
      kind: "material",
      name: "Walnut boards",
      amountCents: 24_500,
      spentOn: "2026-12-01",
      receiptFileId: null,
    });
    const row = await db.query<{ org_id: string; created_by: string | null }>(
      "select org_id, created_by from app.expenses where id = $1",
      [e.id],
    );
    expect(row.rows[0]!.org_id).toBe(shopA);
    expect(row.rows[0]!.created_by).not.toBeNull();

    const patched = await call(patchExpenseRoute, `/api/v1/jobs/${jobId}/expenses/${e.id}`, {
      method: "PATCH",
      token: a,
      params: ctx(jobId, { expenseId: e.id }),
      body: { amountCents: 26_000, kind: "extra", spentOn: "2026-12-02" },
    });
    expect(patched.status).toBe(200);
    expect((await json(patched)).expense).toMatchObject({
      name: "Walnut boards",
      amountCents: 26_000,
      kind: "extra",
      spentOn: "2026-12-02",
    });
    const gone = await call(deleteExpenseRoute, `/api/v1/jobs/${jobId}/expenses/${e.id}`, {
      method: "DELETE",
      token: a,
      params: ctx(jobId, { expenseId: e.id }),
    });
    expect(gone.status).toBe(200);
    expect(await json(gone)).toEqual({ deleted: true });
    expect(await count("app.expenses where id = $1", [e.id])).toBe(0);
    const events = await db.query<{ name: string; props: unknown }>(
      "select name, props from app.events where org_id = $1 and name like 'expense_%' order by occurred_at, id",
      [shopA],
    );
    const mine = events.rows.slice(-3);
    expect(mine.map((r) => r.name)).toEqual([
      "expense_added",
      "expense_changed",
      "expense_removed",
    ]);
    expect(mine.map((r) => r.props)).toEqual([
      { kind: "material", has_receipt: false },
      { kind: "extra", has_receipt: false },
      { kind: "extra" },
    ]);
  });

  it("makes one expense for a repeated key, and needs a key", async () => {
    const { jobId } = await aJob();
    const headers = key();
    await expense(a, jobId, lumber(), headers);
    const again = await expense(a, jobId, lumber(), headers);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(await count("app.expenses where job_id = $1", [jobId])).toBe(1);
    const noKey = await call(addExpenseRoute, `/api/v1/jobs/${jobId}/expenses`, {
      token: a,
      params: ctx(jobId),
      body: lumber(),
    });
    expect(noKey.status).toBe(400);
  });

  it("refuses what is not right, with the box that is wrong", async () => {
    const { jobId } = await aJob();
    const bad: [Record<string, unknown>, string][] = [
      [{ kind: "tool" }, "kind"],
      [{ name: "   " }, "name"],
      [{ name: "x".repeat(201) }, "name"],
      [{ amountCents: 0 }, "amountCents"],
      [{ amountCents: -5 }, "amountCents"],
      [{ amountCents: 12.5 }, "amountCents"],
      [{ amountCents: "1200" }, "amountCents"],
      [{ amountCents: 100_000_000_001 }, "amountCents"],
      [{ spentOn: "2026-02-30" }, "spentOn"],
      [{ spentOn: "12/01/2026" }, "spentOn"],
      [{ spentOn: "1999-12-31" }, "spentOn"],
      [{ receiptFileId: "nope" }, "receiptFileId"],
      [{ receiptFileId: newId() }, "receiptFileId"],
    ];
    for (const [patch, field] of bad) {
      const res = await expense(a, jobId, lumber(patch));
      expect(res.status, JSON.stringify(patch)).toBe(400);
      expect((await json(res)).error.fields?.[field], JSON.stringify(patch)).toBeTruthy();
    }
    expect(await count("app.expenses where job_id = $1", [jobId])).toBe(0);
    const empty = await call(patchExpenseRoute, `/api/v1/jobs/${jobId}/expenses/${newId()}`, {
      method: "PATCH",
      token: a,
      params: ctx(jobId, { expenseId: newId() }),
      body: {},
    });
    expect(empty.status).toBe(400);
  });

  it("takes none on a closed or cancelled job", async () => {
    const { jobId } = await aJob();
    const made = await expense(a, jobId, lumber());
    const expenseId = (await json(made)).expense.id;
    await call(statusRoute, `/api/v1/jobs/${jobId}/status`, {
      token: a,
      params: ctx(jobId),
      body: { status: "cancelled" },
    });
    const before = await snapshot();
    expect((await expense(a, jobId, lumber())).status).toBe(409);
    const patched = await call(patchExpenseRoute, `/api/v1/jobs/${jobId}/expenses/${expenseId}`, {
      method: "PATCH",
      token: a,
      params: ctx(jobId, { expenseId }),
      body: { name: "Changed" },
    });
    expect(patched.status).toBe(409);
    const removed = await call(deleteExpenseRoute, `/api/v1/jobs/${jobId}/expenses/${expenseId}`, {
      method: "DELETE",
      token: a,
      params: ctx(jobId, { expenseId }),
    });
    expect(removed.status).toBe(409);
    expect(await snapshot()).toEqual(before);
    const closed = await aJob(a, "Closed expenses");
    await db.query("update app.jobs set status = 'closed' where id = $1", [closed.jobId]);
    const res = await expense(a, closed.jobId, lumber());
    expect(res.status).toBe(409);
    expect((await json(res)).error.message).toBe(
      "This job is closed, so no more expenses can be added.",
    );
  });

  it("answers 404 for another shop's job and expense, and an expense of another job, changing nothing", async () => {
    const mine = await aJob(a, "Expense mine");
    const other = await aJob(a, "Expense other");
    const theirs = await aJob(b, "Expense theirs");
    const m = (await json(await expense(a, mine.jobId, lumber()))).expense.id;
    const t = (await json(await expense(b, theirs.jobId, lumber()))).expense.id;
    const before = await snapshot();
    const patch = (token: string, jobId: string, expenseId: string) =>
      call(patchExpenseRoute, `/api/v1/jobs/${jobId}/expenses/${expenseId}`, {
        method: "PATCH",
        token,
        params: ctx(jobId, { expenseId }),
        body: { name: "Hijacked" },
      });
    const del = (token: string, jobId: string, expenseId: string) =>
      call(deleteExpenseRoute, `/api/v1/jobs/${jobId}/expenses/${expenseId}`, {
        method: "DELETE",
        token,
        params: ctx(jobId, { expenseId }),
      });
    expect((await expense(a, theirs.jobId, lumber())).status).toBe(404);
    expect((await expense(b, mine.jobId, lumber())).status).toBe(404);
    for (const [token, jobId, expenseId] of [
      [a, mine.jobId, t],
      [a, theirs.jobId, t],
      [b, mine.jobId, m],
      [b, theirs.jobId, m],
      [a, other.jobId, m],
      [a, mine.jobId, newId()],
      [a, mine.jobId, "nope"],
    ] as const) {
      expect((await patch(token, jobId, expenseId)).status).toBe(404);
      expect((await del(token, jobId, expenseId)).status).toBe(404);
    }
    expect(await snapshot()).toEqual(before);
    expect(await count("app.expenses where name = 'Hijacked'")).toBe(0);
  });

  it("will not attach another shop's receipt", async () => {
    const mine = await aJob(a, "Receipt mine");
    const theirs = await aJob(b, "Receipt theirs");
    const photo = await json(await upload(b, theirs.jobId, PNG));
    const res = await expense(a, mine.jobId, lumber({ receiptFileId: photo.fileId }));
    expect(res.status).toBe(400);
    expect(await count("app.expenses where job_id = $1", [mine.jobId])).toBe(0);
  });
});

describe("receipts", () => {
  it.each([
    ["JPEG", JPEG, "image/jpeg", "jpg"],
    ["PNG", PNG, "image/png", "png"],
    ["WebP", WEBP, "image/webp", "webp"],
  ] as const)("keeps a %s and shows it back", async (_name, bytes, contentType, ext) => {
    const { jobId } = await aJob();
    const res = await upload(a, jobId, bytes, contentType);
    expect(res.status).toBe(201);
    const { fileId } = await json(res);
    const row = await db.query<{
      org_id: string;
      kind: string;
      storage_path: string;
      content_type: string;
      size_bytes: number;
      uploaded_by: string | null;
    }>("select * from app.files where id = $1", [fileId]);
    expect(row.rows[0]).toMatchObject({
      org_id: shopA,
      kind: "receipt",
      storage_path: `shops/${shopA}/receipts/${fileId}.${ext}`,
      content_type: contentType,
    });
    expect(Number(row.rows[0]!.size_bytes)).toBe(bytes.byteLength);
    expect(row.rows[0]!.uploaded_by).not.toBeNull();
    expect(store.files.get(row.rows[0]!.storage_path)?.contentType).toBe(contentType);

    const shown = await call(getFile, `/api/v1/files/${fileId}`, { token: a, params: ctx(fileId) });
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe(contentType);
    expect(shown.headers.get("x-content-type-options")).toBe("nosniff");
    expect(shown.headers.get("content-disposition")).toBe(`inline; filename="receipt.${ext}"`);
    expect(shown.headers.get("cache-control")).toBe("private, no-store");
    expect([...new Uint8Array(await shown.arrayBuffer())]).toEqual([...bytes]);
    const ev = await db.query<{ props: unknown }>(
      "select props from app.events where org_id = $1 and name = 'receipt_added' order by occurred_at desc limit 1",
      [shopA],
    );
    expect(ev.rows[0]!.props).toEqual({ bytes: bytes.byteLength, type: ext });
  });

  it("goes with an expense, which can be opened, and goes away with it", async () => {
    const { jobId } = await aJob();
    const { fileId } = await json(await upload(a, jobId, PNG, "image/png"));
    const made = await expense(a, jobId, lumber({ receiptFileId: fileId }));
    expect(made.status).toBe(201);
    const expenseId = (await json(made)).expense.id;
    expect((await detail(a, jobId)).expenses[0].receiptFileId).toBe(fileId);
    // Taking the receipt off an expense deletes the photo: the row and the bytes.
    const off = await call(patchExpenseRoute, `/api/v1/jobs/${jobId}/expenses/${expenseId}`, {
      method: "PATCH",
      token: a,
      params: ctx(jobId, { expenseId }),
      body: { receiptFileId: null },
    });
    expect(off.status).toBe(200);
    expect(await count("app.files where id = $1", [fileId])).toBe(0);
    expect(store.files.size).toBe(0);
    // Removing an expense deletes its photo too.
    const second = await json(await upload(a, jobId, JPEG));
    const two = await json(await expense(a, jobId, lumber({ receiptFileId: second.fileId })));
    await call(deleteExpenseRoute, `/api/v1/jobs/${jobId}/expenses/${two.expense.id}`, {
      method: "DELETE",
      token: a,
      params: ctx(jobId, { expenseId: two.expense.id }),
    });
    expect(await count("app.files where id = $1", [second.fileId])).toBe(0);
    expect(store.files.size).toBe(0);
  });

  it("refuses a PDF, an SVG and anything else that is not a photo, whatever it says it is", async () => {
    const { jobId } = await aJob();
    const before = await snapshot();
    const tries: [string, Uint8Array, string][] = [
      ["a PDF", PDF, "application/pdf"],
      ["a PDF that says it is a PNG", PDF, "image/png"],
      ["an SVG", SVG, "image/svg+xml"],
      ["an SVG that says it is a JPEG", SVG, "image/jpeg"],
      ["a page", text("<html><script>alert(1)</script></html>"), "image/webp"],
      ["a tiny file", new Uint8Array([0xff, 0xd8]), "image/jpeg"],
    ];
    for (const [name, bytes, type] of tries) {
      const res = await upload(a, jobId, bytes, type);
      expect(res.status, name).toBe(415);
      expect((await json(res)).error).toEqual({
        code: "not_an_image",
        message: "That is not a photo we can keep. Use a JPEG, PNG or WebP picture.",
      });
    }
    expect(await snapshot()).toEqual(before);
    // A real photo that says it is something else is kept as what it is.
    const lying = await upload(a, jobId, PNG, "application/pdf");
    expect(lying.status).toBe(201);
    const stored = await db.query<{ content_type: string; storage_path: string }>(
      "select content_type, storage_path from app.files where id = $1",
      [(await json(lying)).fileId],
    );
    expect(stored.rows[0]!.content_type).toBe("image/png");
    expect(stored.rows[0]!.storage_path.endsWith(".png")).toBe(true);
  });

  it("refuses an empty body and one over the limit", async () => {
    const { jobId } = await aJob();
    const empty = await upload(a, jobId, new Uint8Array());
    expect(empty.status).toBe(400);
    expect((await json(empty)).error.message).toBe("Choose a photo to add.");
    const big = new Uint8Array(MAX_RECEIPT_BYTES + 1);
    big.set(JPEG);
    const res = await upload(a, jobId, big, "image/jpeg");
    expect(res.status).toBe(413);
    const exact = new Uint8Array(MAX_RECEIPT_BYTES);
    exact.set(JPEG);
    expect((await upload(a, jobId, exact, "image/jpeg")).status).toBe(201);
  });

  describe("the limit per job and the clean-up of unused photos", () => {
    /** Photos nobody attached, from earlier tests, are cleared so these counts are exact. */
    const receipts = () => count("app.files where kind = 'receipt'");
    async function clearLoose() {
      const gone = await db.query<{ storage_path: string }>(
        `delete from app.files where kind = 'receipt'
          and id not in (select receipt_file_id from app.expenses where receipt_file_id is not null)
          returning storage_path`,
      );
      for (const row of gone.rows) store.files.delete(row.storage_path);
    }
    const ageDays = (fileId: string, days: number) =>
      db.query(
        "update app.files set created_at = now() - ($2::int * interval '1 day') where id = $1",
        [fileId, days],
      );
    const pathOf = async (fileId: string) =>
      (
        await db.query<{ storage_path: string }>(
          "select storage_path from app.files where id = $1",
          [fileId],
        )
      ).rows[0]?.storage_path;

    it("refuses the photo after the limit with plain words, and keeps what is there", async () => {
      await clearLoose();
      const { jobId } = await aJob(a, "Limit table");
      for (let i = 0; i < MAX_RECEIPT_PHOTOS_PER_JOB; i++) {
        expect((await upload(a, jobId, PNG)).status).toBe(201);
      }
      const before = await snapshot();
      const over = await upload(a, jobId, PNG);
      expect(over.status).toBe(409);
      expect((await json(over)).error).toEqual({
        code: "receipt_limit",
        message: `This job already has ${MAX_RECEIPT_PHOTOS_PER_JOB} receipt photos, which is the most we keep. Remove a photo you no longer need, then add this one.`,
      });
      expect(await snapshot()).toEqual(before);
      // Attached photos count too, and taking one off the job makes room.
      const photo = (
        await db.query<{ id: string }>("select id from app.files where kind = 'receipt' limit 1")
      ).rows[0]!.id;
      const made = await json(await expense(a, jobId, lumber({ receiptFileId: photo })));
      expect((await upload(a, jobId, PNG)).status).toBe(409);
      const del = await call(
        deleteExpenseRoute,
        `/api/v1/jobs/${jobId}/expenses/${made.expense.id}`,
        {
          method: "DELETE",
          token: a,
          params: ctx(jobId, { expenseId: made.expense.id }),
        },
      );
      expect(del.status).toBe(200);
      expect((await upload(a, jobId, PNG)).status).toBe(201);
    });

    it("counts only this job's photos: another job's photos waiting to be attached never fill it", async () => {
      await clearLoose();
      const { jobId: busy } = await aJob(a, "Busy table");
      const { jobId: quiet } = await aJob(a, "Quiet table");
      // The busy job fills up with photos nobody has attached yet.
      for (let i = 0; i < MAX_RECEIPT_PHOTOS_PER_JOB; i++) {
        expect((await upload(a, busy, PNG)).status).toBe(201);
      }
      expect((await upload(a, busy, PNG)).status).toBe(409);
      // The quiet job still takes its own photo, and each photo records its job.
      const own = (await json(await upload(a, quiet, PNG))).fileId as string;
      const rows = await db.query<{ job_id: string | null; n: number }>(
        "select job_id, count(*)::int as n from app.files where kind = 'receipt' and job_id in ($1, $2) group by job_id",
        [busy, quiet],
      );
      expect(Object.fromEntries(rows.rows.map((r) => [r.job_id, r.n]))).toEqual({
        [busy]: MAX_RECEIPT_PHOTOS_PER_JOB,
        [quiet]: 1,
      });
      expect(
        (await db.query("select 1 from app.files where id = $1 and job_id = $2", [own, quiet]))
          .rowCount,
      ).toBe(1);
    });

    it("still counts a photo from before 0008 (no job) once it is attached to this job", async () => {
      await clearLoose();
      const { jobId } = await aJob(a, "Older photo table");
      for (let i = 0; i < MAX_RECEIPT_PHOTOS_PER_JOB - 2; i++) {
        expect((await upload(a, jobId, PNG)).status).toBe(201);
      }
      // One more, made to look like a photo added before photos recorded their job.
      const old = (await json(await upload(a, jobId, PNG))).fileId as string;
      await db.query("update app.files set job_id = null where id = $1", [old]);
      // Attached to this job's expense it counts: 28 + 1, so one more fits and then the job is full.
      expect((await expense(a, jobId, lumber({ receiptFileId: old }))).status).toBe(201);
      expect((await upload(a, jobId, PNG)).status).toBe(201);
      expect((await upload(a, jobId, PNG)).status).toBe(409);
    });

    it("removes photos nobody attached once they are a day old, and only those", async () => {
      await clearLoose();
      const { jobId } = await aJob(a, "Clean-up table");
      const unusedOld = (await json(await upload(a, jobId, PNG))).fileId as string;
      const attachedOld = (await json(await upload(a, jobId, PNG))).fileId as string;
      const unusedFresh = (await json(await upload(a, jobId, PNG))).fileId as string;
      const unusedAlmost = (await json(await upload(a, jobId, PNG))).fileId as string;
      expect((await expense(a, jobId, lumber({ receiptFileId: attachedOld }))).status).toBe(201);
      await ageDays(unusedOld, 2);
      await ageDays(attachedOld, 2);
      await ageDays(unusedAlmost, 0);
      await db.query(
        "update app.files set created_at = now() - interval '23 hours' where id = $1",
        [unusedAlmost],
      );
      const oldPath = (await pathOf(unusedOld))!;
      expect(store.files.has(oldPath)).toBe(true);

      expect((await upload(a, jobId, PNG)).status).toBe(201);
      expect(await pathOf(unusedOld)).toBeUndefined();
      expect(store.files.has(oldPath)).toBe(false);
      for (const kept of [attachedOld, unusedFresh, unusedAlmost]) {
        expect(await pathOf(kept), kept).toBeDefined();
        expect(store.files.has((await pathOf(kept))!)).toBe(true);
      }
    });

    it("clears old unused photos even when the answer is that the job is full", async () => {
      await clearLoose();
      const base = await receipts();
      const { jobId } = await aJob(a, "Full and stale table");
      const ids: string[] = [];
      for (let i = 0; i < MAX_RECEIPT_PHOTOS_PER_JOB; i++) {
        ids.push((await json(await upload(a, jobId, PNG))).fileId);
      }
      expect((await upload(a, jobId, PNG)).status).toBe(409);
      for (const id of ids.slice(0, 5)) await ageDays(id, 3);
      // The five old ones make room: this one is kept.
      expect((await upload(a, jobId, PNG)).status).toBe(201);
      expect((await receipts()) - base).toBe(MAX_RECEIPT_PHOTOS_PER_JOB - 4);
      // And when the job is still full after a clean-up, the clean-up stays done.
      for (let i = 0; i < 4; i++) await upload(a, jobId, PNG);
      for (const id of ids.slice(5, 8)) await ageDays(id, 3);
      for (let i = 0; i < 3; i++) expect((await upload(a, jobId, PNG)).status).toBe(201);
      expect((await upload(a, jobId, PNG)).status).toBe(409);
    });

    it("removes a small batch at a time", async () => {
      await clearLoose();
      const base = await receipts();
      const { jobId } = await aJob(a, "Batch table");
      const total = UNUSED_PHOTOS_PER_SWEEP + 3;
      const ids: string[] = [];
      for (let i = 0; i < total; i++) ids.push((await json(await upload(a, jobId, PNG))).fileId);
      expect(total).toBeLessThanOrEqual(MAX_RECEIPT_PHOTOS_PER_JOB);
      for (const id of ids) await ageDays(id, 3);
      expect((await upload(a, jobId, PNG)).status).toBe(201);
      expect((await receipts()) - base).toBe(3 + 1);
    });
  });

  it("keeps the wrapper's checks: signed in, from our own pages, JSON is not required", async () => {
    const { jobId } = await aJob();
    expect(
      (
        await call(receiptRoute, `/api/v1/jobs/${jobId}/receipts`, {
          params: ctx(jobId),
          bytes: PNG,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await call(receiptRoute, `/api/v1/jobs/${jobId}/receipts`, {
          token: a,
          params: ctx(jobId),
          bytes: PNG,
          bare: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(receiptRoute, `/api/v1/jobs/${jobId}/receipts`, {
          token: a,
          params: ctx(jobId),
          bytes: PNG,
          headers: { "content-type": "image/png", "sec-fetch-site": "cross-site" },
        })
      ).status,
    ).toBe(403);
  });

  it("leaves nothing behind when the bytes cannot be stored", async () => {
    const { jobId } = await aJob();
    const before = await snapshot();
    store.failPut = true;
    const res = await upload(a, jobId, PNG);
    expect(res.status).toBe(500);
    expect((await json(res)).error.code).toBe("server_error");
    expect(await snapshot()).toEqual(before);
    expect(store.files.size).toBe(0);
  });

  it("leaves nothing behind when the write fails half way through", async () => {
    const { jobId } = await aJob();
    const before = await snapshot();
    store.failAfterWriting = true;
    const res = await upload(a, jobId, JPEG);
    expect(res.status).toBe(500);
    expect(await snapshot()).toEqual(before);
    expect(store.files.size).toBe(0);
  });

  it("removes the bytes when the database refuses the row after they were written", async () => {
    const { jobId } = await aJob();
    const before = await snapshot();
    // Make the last step of the upload (its event) fail, after the bytes were stored.
    await db.query(
      "alter table app.events add constraint no_receipt_events check (name <> 'receipt_added') not valid",
    );
    try {
      const res = await upload(a, jobId, WEBP);
      expect(res.status).toBe(400);
    } finally {
      await db.query("alter table app.events drop constraint no_receipt_events");
    }
    expect(await snapshot()).toEqual(before);
    expect(store.files.size).toBe(0);
  });

  it("takes no receipt on a closed or cancelled job, and answers 404 for another shop's job", async () => {
    const mine = await aJob(a, "Receipt closed");
    const theirs = await aJob(b, "Receipt other");
    const before = await snapshot();
    expect((await upload(a, theirs.jobId, PNG)).status).toBe(404);
    expect((await upload(b, mine.jobId, PNG)).status).toBe(404);
    expect((await upload(a, newId(), PNG)).status).toBe(404);
    expect(await snapshot()).toEqual(before);
    await db.query("update app.jobs set status = 'closed' where id = $1", [mine.jobId]);
    expect((await upload(a, mine.jobId, PNG)).status).toBe(409);
    expect(await count("app.files")).toBe(before.files);
  });
});

describe("opening a file", () => {
  it("answers 404, the same plain 404, for another shop's file, a missing one and a bad id", async () => {
    const mine = await aJob(a, "Files mine");
    const theirs = await aJob(b, "Files theirs");
    const { fileId } = await json(await upload(b, theirs.jobId, PNG));
    const { fileId: mineId } = await json(await upload(a, mine.jobId, PNG));
    const get = (token: string | undefined, id: string) =>
      call(getFile, `/api/v1/files/${id}`, { token, params: ctx(id) });
    const answers = [];
    for (const id of [fileId, newId(), "nope"]) {
      const res = await get(a, id);
      answers.push({ status: res.status, body: await json(res) });
    }
    for (const x of answers) expect(x.status).toBe(404);
    expect(new Set(answers.map((x) => JSON.stringify(x.body))).size).toBe(1);
    expect((await get(b, mineId)).status).toBe(404);
    expect((await get(undefined, mineId)).status).toBe(401);
    expect((await get(member, mineId)).status).toBe(200); // a member of the same shop
  });

  it("serves only photos: not an export, not a type that is not a photo, not bytes that are gone", async () => {
    const { jobId } = await aJob();
    const { fileId } = await json(await upload(a, jobId, PNG));
    const path = (
      await db.query<{ storage_path: string }>("select storage_path from app.files where id = $1", [
        fileId,
      ])
    ).rows[0]!.storage_path;
    const get = (id: string) => call(getFile, `/api/v1/files/${id}`, { token: a, params: ctx(id) });
    // The bytes are gone from the store.
    const kept = store.files.get(path)!;
    store.files.delete(path);
    expect((await get(fileId)).status).toBe(404);
    store.files.set(path, kept);
    // A file row that is an export. Only a receipt records a job (migration 0008), so the job goes.
    await db.query("update app.files set kind = 'export', job_id = null where id = $1", [fileId]);
    expect((await get(fileId)).status).toBe(404);
    // A photo row whose type is not an image.
    await db.query(
      "update app.files set kind = 'photo', content_type = 'text/html' where id = $1",
      [fileId],
    );
    expect((await get(fileId)).status).toBe(404);
    await db.query(
      "update app.files set kind = 'photo', content_type = 'image/png' where id = $1",
      [fileId],
    );
    expect((await get(fileId)).status).toBe(200);
  });
});

describe("the deposit", () => {
  const deposit = (token: string, jobId: string, body: Record<string, unknown>) =>
    call(depositRoute, `/api/v1/jobs/${jobId}/deposit`, { token, params: ctx(jobId), body });

  it("marks it received with a note, keeps the first time, and takes it back", async () => {
    const { jobId } = await aJob();
    const res = await deposit(a, jobId, { received: true, note: "  Paid by card  " });
    expect(res.status).toBe(200);
    const job = (await json(res)).job;
    expect(job.depositCents).toBe(30_760);
    expect(job.depositNote).toBe("Paid by card");
    expect(typeof job.depositReceivedAt).toBe("string");
    const again = (await json(await deposit(a, jobId, { received: true }))).job;
    expect(again.depositReceivedAt).toBe(job.depositReceivedAt);
    expect(again.depositNote).toBe("Paid by card");
    const off = (await json(await deposit(a, jobId, { received: false }))).job;
    expect(off.depositReceivedAt).toBeNull();
    expect(off.depositNote).toBeNull();
    const events = await db.query<{ props: unknown }>(
      "select props from app.events where org_id = $1 and name = 'deposit_marked' order by occurred_at, id",
      [shopA],
    );
    expect(events.rows.slice(-3).map((r) => r.props)).toEqual([
      { received: true },
      { received: true },
      { received: false },
    ]);
  });

  it("refuses a bad body, a job with no deposit and a closed job, and answers 404 for another shop", async () => {
    const { jobId } = await aJob();
    expect((await deposit(a, jobId, { received: "yes" })).status).toBe(400);
    expect((await deposit(a, jobId, { received: true, note: "x".repeat(501) })).status).toBe(400);
    const free = await aJob(a, "No deposit", { depositPercent: 0 });
    const res = await deposit(a, free.jobId, { received: true });
    expect(res.status).toBe(409);
    expect((await json(res)).error.message).toBe("No deposit was asked for on this job.");
    const before = await snapshot();
    expect((await deposit(b, jobId, { received: true })).status).toBe(404);
    expect((await deposit(a, newId(), { received: true })).status).toBe(404);
    await db.query("update app.jobs set status = 'closed' where id = $1", [jobId]);
    expect((await deposit(a, jobId, { received: true })).status).toBe(409);
    expect((await snapshot()).deposit).toBe(before.deposit);
  });
});

describe("the job's state", () => {
  const setStatus = (token: string, jobId: string, status: string) =>
    call(statusRoute, `/api/v1/jobs/${jobId}/status`, {
      token,
      params: ctx(jobId),
      body: { status },
    });

  it("moves between open, in progress, done and cancelled by the written rules", async () => {
    const { jobId } = await aJob();
    expect((await detail(a, jobId)).status).toBe("open");
    const done = await setStatus(a, jobId, "done");
    expect(done.status).toBe(200);
    expect((await json(done)).job.status).toBe("done");
    expect((await json(await setStatus(a, jobId, "in_progress"))).job.status).toBe("in_progress");
    expect((await json(await setStatus(a, jobId, "done"))).job.status).toBe("done");
    // The same state again is not an error and writes no event.
    const eventsBefore = await count("app.events where name = 'job_status_changed'");
    expect((await setStatus(a, jobId, "done")).status).toBe(200);
    expect(await count("app.events where name = 'job_status_changed'")).toBe(eventsBefore);
    expect((await json(await setStatus(a, jobId, "cancelled"))).job.status).toBe("cancelled");
    const ev = await db.query<{ props: unknown }>(
      "select props from app.events where org_id = $1 and name = 'job_status_changed' order by occurred_at, id",
      [shopA],
    );
    expect(ev.rows.slice(-4).map((r) => r.props)).toEqual([
      { from: "open", to: "done" },
      { from: "done", to: "in_progress" },
      { from: "in_progress", to: "done" },
      { from: "done", to: "cancelled" },
    ]);
  });

  it("will not set closed, and will not move a closed or cancelled job", async () => {
    const { jobId } = await aJob();
    const closed = await setStatus(a, jobId, "closed");
    expect(closed.status).toBe(400);
    expect((await detail(a, jobId)).status).toBe("open");
    expect((await setStatus(a, jobId, "open")).status).toBe(400);
    await setStatus(a, jobId, "cancelled");
    const back = await setStatus(a, jobId, "in_progress");
    expect(back.status).toBe(409);
    expect((await json(back)).error.code).toBe("job_cancelled");
    const other = await aJob(a, "Closed state");
    await db.query("update app.jobs set status = 'closed' where id = $1", [other.jobId]);
    const res = await setStatus(a, other.jobId, "in_progress");
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("job_closed");
  });

  it("answers 404 for another shop's job and changes nothing", async () => {
    const mine = await aJob(a, "State mine");
    const before = await snapshot();
    expect((await setStatus(b, mine.jobId, "cancelled")).status).toBe(404);
    expect((await setStatus(a, newId(), "cancelled")).status).toBe(404);
    expect(await snapshot()).toEqual(before);
  });
});

describe("reading a job", () => {
  it("answers 404 for another shop's job and for an id that is not an id", async () => {
    const { jobId } = await aJob();
    for (const [token, id] of [
      [b, jobId],
      [a, newId()],
      [a, "nope"],
    ] as const) {
      const res = await call(getJobRoute, `/api/v1/jobs/${id}`, { token, params: ctx(id) });
      expect(res.status).toBe(404);
      expect((await json(res)).error.message).toBe("We could not find that job.");
    }
    expect((await call(getJobRoute, `/api/v1/jobs/${jobId}`, { params: ctx(jobId) })).status).toBe(
      401,
    );
  });

  it("lets a member of the shop read it", async () => {
    const { jobId } = await aJob();
    const res = await call(getJobRoute, `/api/v1/jobs/${jobId}`, {
      token: member,
      params: ctx(jobId),
    });
    expect(res.status).toBe(200);
  });
});

describe("events", () => {
  it("hold only numbers, true or false and short codes: never a name, a note or free text", async () => {
    const { jobId } = await aJob(a, "Secret Name Table");
    const note = "My private note about Pat";
    await logTime(a, jobId, typed("Design", 30, { note }));
    await expense(a, jobId, lumber({ name: "Private supplier invoice" }));
    await upload(a, jobId, PNG);
    const rows = await db.query<{ name: string; props: Record<string, unknown> }>(
      `select name, props from app.events where org_id = $1
        and name in ('job_started','time_logged','time_corrected','expense_added','expense_changed',
                     'expense_removed','receipt_added','deposit_marked','job_status_changed')`,
      [shopA],
    );
    expect(rows.rows.length).toBeGreaterThan(0);
    for (const row of rows.rows) {
      for (const [k, v] of Object.entries(row.props)) {
        const plain =
          typeof v === "number" ||
          typeof v === "boolean" ||
          (typeof v === "string" && /^[A-Za-z0-9_.:-]{0,64}$/.test(v));
        expect(plain, `${row.name}.${k}`).toBe(true);
      }
    }
    const everything = JSON.stringify(rows.rows);
    for (const secret of ["Secret", "Pat", "private", "Private", "Walnut", "pay.example"]) {
      expect(everything).not.toContain(secret);
    }
  });
});
