// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as listSuggestions } from "@/app/api/v1/suggestions/route";
import { POST as decideRoute } from "@/app/api/v1/suggestions/[id]/decide/route";
import { DELETE as removeMultiplierRoute } from "@/app/api/v1/job-types/[id]/multipliers/route";
import { PATCH as patchKind } from "@/app/api/v1/job-types/[id]/route";
import { POST as addKind } from "@/app/api/v1/job-types/route";
import { POST as startJobRoute } from "@/app/api/v1/jobs/route";
import { GET as getJobRoute } from "@/app/api/v1/jobs/[id]/route";
import { POST as closeOutRoute } from "@/app/api/v1/jobs/[id]/close-out/route";
import { POST as depositRoute } from "@/app/api/v1/jobs/[id]/deposit/route";
import { POST as addExpenseRoute } from "@/app/api/v1/jobs/[id]/expenses/route";
import { POST as statusRoute } from "@/app/api/v1/jobs/[id]/status/route";
import { POST as timeRoute } from "@/app/api/v1/jobs/[id]/time-entries/route";
import { PUT as putDraft } from "@/app/api/v1/quotes/[id]/draft/route";
import { GET as getQuote } from "@/app/api/v1/quotes/[id]/route";
import { POST as closeRoute } from "@/app/api/v1/quotes/[id]/close/route";
import { POST as sendRoute } from "@/app/api/v1/quotes/[id]/send/route";
import { POST as versionsRoute } from "@/app/api/v1/quotes/[id]/versions/route";
import { POST as addQuote } from "@/app/api/v1/quotes/route";
import { PUT as putRate } from "@/app/api/v1/shop-rate/route";
import { POST as shops } from "@/app/api/v1/shops/route";
import { MemoryRateLimiter, setRateLimiterForTests } from "@/server/rate-limit";
import { call, signIn, startServer, stopServer } from "./harness";

let db: DbConnection;
let a: string; // owner of Alder
let b: string; // owner of Birch
let member: string; // a member (not owner) of Alder

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as any;
const ctx = (id: string, more: Record<string, string> = {}) => ({ id, ...more });
let keyCount = 0;
const key = () => ({ "idempotency-key": `closeout-key-${++keyCount}-${Date.now()}` });
const newId = () => crypto.randomUUID();

beforeAll(async () => {
  db = await startServer();
  a = await signIn(db, "alder.close@example.com");
  b = await signIn(db, "birch.close@example.com");
  member = await signIn(db, "rowan.close@example.com");
  for (const [token, shopName] of [
    [a, "Alder Close Shop"],
    [b, "Birch Close Shop"],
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
  const shopA = (
    await db.query<{ id: string }>("select id from app.organizations where name = $1", [
      "Alder Close Shop",
    ])
  ).rows[0]!.id;
  const rowan = (
    await db.query<{ id: string }>(
      "select id from app.users where email = 'rowan.close@example.com'",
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
beforeEach(() => setRateLimiterForTests(new MemoryRateLimiter()));

// ---------------------------------------------------------------------------
// Setting up quotes, jobs, time and expenses
// ---------------------------------------------------------------------------

/** A kind of work with these stages, for shop A (or B). */
async function kindWith(name: string, stages: string[], token = a): Promise<string> {
  const res = await call(addKind, "/api/v1/job-types", { token, body: { name, stages } });
  expect(res.status).toBe(201);
  return (await json(res)).jobType.id;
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

/** A sent quote and its fingerprint. Uses the engine's own price when the patch changes it. */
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
  if (saved.status === 409) saved = await save((await json(saved)).current.priceCents);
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
  return id;
}

/** A job started from a quote the maker marked approved. */
async function aJob(token: string, title: string, patch: Record<string, unknown> = {}) {
  const quoteId = await sentQuote(token, title, patch);
  const closed = await call(closeRoute, `/api/v1/quotes/${quoteId}/close`, {
    token,
    params: ctx(quoteId),
    body: { outcome: "approved" },
  });
  expect(closed.status).toBe(200);
  const res = await call(startJobRoute, "/api/v1/jobs", {
    token,
    body: { quoteId },
    headers: key(),
  });
  expect(res.status).toBe(201);
  return { quoteId, jobId: (await json(res)).job.id as string };
}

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

const spend = async (
  token: string,
  jobId: string,
  kind: "material" | "extra",
  amountCents: number,
) => {
  const res = await call(addExpenseRoute, `/api/v1/jobs/${jobId}/expenses`, {
    token,
    params: ctx(jobId),
    body: { kind, name: "Something for the job", amountCents, spentOn: "2026-12-01" },
    headers: key(),
  });
  expect(res.status).toBe(201);
};

const setStatus = (token: string, jobId: string, status: string) =>
  call(statusRoute, `/api/v1/jobs/${jobId}/status`, {
    token,
    params: ctx(jobId),
    body: { status },
  });

const markDone = async (token: string, jobId: string) =>
  expect((await setStatus(token, jobId, "done")).status).toBe(200);

const closeOut = (token: string, jobId: string, headers: object = key()) =>
  call(closeOutRoute, `/api/v1/jobs/${jobId}/close-out`, {
    token,
    params: ctx(jobId),
    body: {},
    headers: headers as Record<string, string>,
  });

const detail = async (token: string, jobId: string) => {
  const res = await call(getJobRoute, `/api/v1/jobs/${jobId}`, { token, params: ctx(jobId) });
  expect(res.status).toBe(200);
  return (await json(res)).job;
};

const count = async (sql: string, params: unknown[] = []) =>
  (await db.query<{ n: number }>(`select count(*)::int as n from ${sql}`, params)).rows[0]!.n;

/** A job of this kind with Design and Milling quoted (60 and 150 minutes), time logged, done and closed. */
async function closedJob(
  kindId: string | null,
  title: string,
  actual: { Design?: number; Milling?: number } = { Design: 60, Milling: 195 },
  token = a,
) {
  const { jobId } = await aJob(token, title, { jobTypeId: kindId });
  for (const [stage, minutes] of Object.entries(actual))
    await logTime(token, jobId, stage, minutes);
  await markDone(token, jobId);
  const res = await closeOut(token, jobId);
  expect(res.status).toBe(201);
  return { jobId, body: await json(res) };
}

const decide = (token: string, id: string, body: unknown, headers: object = {}) =>
  call(decideRoute, `/api/v1/suggestions/${id}/decide`, {
    token,
    params: ctx(id),
    body,
    headers: headers as Record<string, string>,
  });

const multipliersOf = async (kindId: string) =>
  (
    await db.query<{ stage_multipliers: Record<string, number> }>(
      "select stage_multipliers from app.job_types where id = $1",
      [kindId],
    )
  ).rows[0]!.stage_multipliers;

// ---------------------------------------------------------------------------

describe("closing a job out", () => {
  it("works quoted against actual with the engine and freezes it", async () => {
    const { jobId, quoteId } = await (async () => {
      const made = await aJob(a, "Walnut table, full path");
      await logTime(a, made.jobId, "Design", 90); // quoted 60
      await logTime(a, made.jobId, "Milling", 100); // quoted 150
      await spend(a, made.jobId, "material", 30_000);
      await spend(a, made.jobId, "extra", 2_000);
      await markDone(a, made.jobId);
      return made;
    })();
    void quoteId;

    const live = await detail(a, jobId);
    expect(live.status).toBe("done");
    expect(live.closeout).toBeNull();
    expect(live.progress.closeout.profitPerHourCents).toBe(9322); // (61520 - 32000) x 60 / 190
    expect(live.progress.closeout.stages).toMatchObject([
      { stage: "Design", quotedMinutes: 60, actualMinutes: 90, differenceMinutes: 30, ratio: 1.5 },
      { stage: "Milling", quotedMinutes: 150, actualMinutes: 100, differenceMinutes: -50 },
    ]);

    const res = await closeOut(member, jobId); // any member may close
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.job.status).toBe("closed");
    expect(body.job.progress).toBeNull();
    expect(body.closeout).toMatchObject({
      priceCents: 61520,
      actualCostCents: 32_000,
      profitPerHourCents: 9322,
      engineVersion: "1.1.0",
    });
    // The same numbers the live review showed.
    expect(body.closeout.snapshot.closeout).toEqual(live.progress.closeout);
    expect(body.closeout.snapshot.actualMaterialsCents).toBe(30_000);
    expect(body.closeout.snapshot.quotedMaterialsCents).toBe(13_200 * 1);
    expect(body.lessons.kind).toBeNull();

    const row = await db.query<{
      price_cents: string | number;
      actual_cost_cents: string | number;
      profit_per_hour_cents: string | number;
      engine_version: string;
    }>("select * from app.closeouts where job_id = $1", [jobId]);
    expect(row.rows).toHaveLength(1);
    expect(Number(row.rows[0]!.price_cents)).toBe(61520);
    expect(Number(row.rows[0]!.actual_cost_cents)).toBe(32_000);
    expect(Number(row.rows[0]!.profit_per_hour_cents)).toBe(9322);
    expect((await detail(a, jobId)).status).toBe("closed");
  });

  it("records one event with numbers and short codes only", async () => {
    const { jobId } = await closedJob(null, "Event table");
    const ev = await db.query<{ props: Record<string, unknown> }>(
      "select props from app.events where name = 'job_closed' order by occurred_at desc limit 1",
    );
    expect(jobId).toBeTruthy();
    const props = ev.rows[0]!.props;
    expect(props).toMatchObject({ price_cents: 61520, has_kind: false, engine_version: "1.1.0" });
    for (const v of Object.values(props)) {
      expect(["number", "boolean", "string"].includes(typeof v) || v === null).toBe(true);
    }
    expect(JSON.stringify(props)).not.toContain("Event table");
  });

  it("answers a second close-out with the first, never a second row", async () => {
    const { jobId, body } = await closedJob(null, "Closed twice");
    const again = await closeOut(a, jobId); // a new key
    expect(again.status).toBe(200);
    expect((await json(again)).closeout.id).toBe(body.closeout.id);
    const headers = key();
    const first = await closeOut(a, jobId, headers);
    const replay = await closeOut(a, jobId, headers);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect((await json(replay)).closeout.id).toBe((await json(first)).closeout.id);
    expect(await count("app.closeouts where job_id = $1", [jobId])).toBe(1);
  });

  it("closes once when two presses arrive together", async () => {
    const { jobId } = await aJob(a, "Pressed twice at once");
    await logTime(a, jobId, "Design", 30);
    await markDone(a, jobId);
    const [x, y] = await Promise.all([closeOut(a, jobId), closeOut(a, jobId)]);
    expect([x.status, y.status].sort()).toEqual([200, 201]);
    expect(await count("app.closeouts where job_id = $1", [jobId])).toBe(1);
  });

  it("closes only a job marked done, and says so in plain words", async () => {
    const open = await aJob(a, "Still open");
    let res = await closeOut(a, open.jobId);
    expect(res.status).toBe(409);
    expect((await json(res)).error).toEqual({
      code: "not_done",
      message: "Mark the work as done first. Then you can close out the job.",
    });
    await logTime(a, open.jobId, "Design", 20); // now in progress
    res = await closeOut(a, open.jobId);
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("not_done");
    expect(await count("app.closeouts where job_id = $1", [open.jobId])).toBe(0);
    expect((await detail(a, open.jobId)).status).toBe("in_progress");
  });

  it("never closes a cancelled job", async () => {
    const { jobId } = await aJob(a, "Cancelled one");
    expect((await setStatus(a, jobId, "cancelled")).status).toBe(200);
    const res = await closeOut(a, jobId);
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("job_cancelled");
    expect(await count("app.closeouts where job_id = $1", [jobId])).toBe(0);
  });

  it("keeps another shop out: a plain 404, and nothing changes", async () => {
    const { jobId } = await aJob(b, "Birch table");
    await markDone(b, jobId);
    const before = await count("app.closeouts");
    for (const id of [jobId, newId()]) {
      const res = await closeOut(a, id);
      expect(res.status).toBe(404);
      expect((await json(res)).error.code).toBe("not_found");
    }
    const bad = await closeOut(a, "not-an-id");
    expect(bad.status).toBe(404);
    expect(await count("app.closeouts")).toBe(before);
    expect((await detail(b, jobId)).status).toBe("done");
  });

  it("needs a key and a signed-in person", async () => {
    const { jobId } = await aJob(a, "Keyed close");
    await markDone(a, jobId);
    const noKey = await call(closeOutRoute, `/api/v1/jobs/${jobId}/close-out`, {
      token: a,
      params: ctx(jobId),
      body: {},
    });
    expect(noKey.status).toBe(400);
    expect((await json(noKey)).error.code).toBe("idempotency_key_needed");
    const out = await call(closeOutRoute, `/api/v1/jobs/${jobId}/close-out`, {
      params: ctx(jobId),
      body: {},
      headers: key(),
    });
    expect(out.status).toBe(401);
    expect(await count("app.closeouts where job_id = $1", [jobId])).toBe(0);
  });

  it("freezes everything: no more time, expenses, deposit or state, and the snapshot is read back as stored", async () => {
    const { jobId, body } = await closedJob(null, "Frozen table");
    const entry = { clientId: newId(), stage: "Design", minutes: 5 };
    const late = await call(timeRoute, `/api/v1/jobs/${jobId}/time-entries`, {
      token: a,
      params: ctx(jobId),
      body: entry,
      headers: { "idempotency-key": entry.clientId },
    });
    expect(late.status).toBe(409);
    expect((await json(late)).error.code).toBe("job_closed");
    const exp = await call(addExpenseRoute, `/api/v1/jobs/${jobId}/expenses`, {
      token: a,
      params: ctx(jobId),
      body: { kind: "extra", name: "Late", amountCents: 100, spentOn: "2026-12-02" },
      headers: key(),
    });
    expect(exp.status).toBe(409);
    expect((await setStatus(a, jobId, "in_progress")).status).toBe(409);
    expect(
      (
        await call(depositRoute, `/api/v1/jobs/${jobId}/deposit`, {
          token: a,
          params: ctx(jobId),
          body: { received: true },
        })
      ).status,
    ).toBe(409);

    // Even a row added behind the app's back does not change what the close-out says.
    await db.query(
      `insert into app.expenses (org_id, job_id, kind, name, amount_cents, spent_on)
       select org_id, id, 'material', 'Sneaked in', 99999, current_date from app.jobs where id = $1`,
      [jobId],
    );
    const shown = await detail(a, jobId);
    expect(shown.closeout.snapshot).toEqual(body.closeout.snapshot);
    expect(shown.closeout.actualCostCents).toBe(body.closeout.actualCostCents);
    expect(shown.progress).toBeNull();
  });

  describe("edge cases", () => {
    it("a job with no time at all: no hourly number, and the price and cost still count", async () => {
      const { jobId } = await aJob(a, "Nothing logged");
      await markDone(a, jobId);
      const live = await detail(a, jobId);
      expect(live.progress.check).toBeNull();
      expect(live.progress.closeout.profitPerHourCents).toBeNull();
      const res = await closeOut(a, jobId);
      expect(res.status).toBe(201);
      const { closeout } = await json(res);
      expect(closeout.profitPerHourCents).toBeNull();
      expect(closeout.snapshot.check).toBeNull();
      expect(closeout.snapshot.closeout.totalActualMinutes).toBe(0);
      expect(closeout.priceCents).toBe(61520);
      const row = await db.query<{ profit_per_hour_cents: string | number }>(
        "select profit_per_hour_cents from app.closeouts where job_id = $1",
        [jobId],
      );
      expect(Number(row.rows[0]!.profit_per_hour_cents)).toBe(0); // the column cannot be empty
    });

    it("a job that lost money: a negative hour", async () => {
      const { jobId } = await aJob(a, "Lost money");
      await logTime(a, jobId, "Design", 600);
      await logTime(a, jobId, "Milling", 600);
      await spend(a, jobId, "material", 90_000);
      await markDone(a, jobId);
      const res = await closeOut(a, jobId);
      const { closeout } = await json(res);
      expect(closeout.profitPerHourCents).toBeLessThan(0);
      expect(closeout.snapshot.check.leftOverCents).toBeLessThan(0);
      const row = await db.query<{ profit_per_hour_cents: string | number }>(
        "select profit_per_hour_cents from app.closeouts where job_id = $1",
        [jobId],
      );
      expect(Number(row.rows[0]!.profit_per_hour_cents)).toBe(closeout.profitPerHourCents);
    });

    it("an expense-only job: marked done, then closed", async () => {
      const { jobId } = await aJob(a, "Only expenses");
      await spend(a, jobId, "material", 12_345);
      expect((await detail(a, jobId)).status).toBe("open");
      await markDone(a, jobId);
      const res = await closeOut(a, jobId);
      expect(res.status).toBe(201);
      const { closeout } = await json(res);
      expect(closeout.actualCostCents).toBe(12_345);
      expect(closeout.snapshot.closeout.materialsGapCents).toBe(12_345 - 13_200);
      expect(closeout.profitPerHourCents).toBeNull();
    });

    it("a quote with no labour: the single stage Work", async () => {
      const { jobId } = await aJob(a, "No labour quote", {
        labour: [],
        expectedPriceCents: 1,
      });
      expect((await detail(a, jobId)).stages.map((s: { key: string }) => s.key)).toEqual(["Work"]);
      await logTime(a, jobId, "Work", 120);
      await markDone(a, jobId);
      const { closeout } = await json(await closeOut(a, jobId));
      expect(closeout.snapshot.closeout.stages).toMatchObject([
        { stage: "Work", quotedMinutes: 0, actualMinutes: 120, ratio: null },
      ]);
      expect(closeout.profitPerHourCents).not.toBeNull();
    });

    it("time on a stage the quote did not have, and a stage quoted at zero minutes", async () => {
      const kindId = await kindWith("Edge table", ["Design", "Milling", "Carving", "Finish"]);
      const { jobId } = await aJob(a, "Extra stages", {
        jobTypeId: kindId,
        labour: [
          { id: "l1", stage: "Design", minutes: 60 },
          { id: "l2", stage: "Finish", minutes: 0 },
        ],
      });
      await logTime(a, jobId, "Carving", 45); // the kind has it, the quote does not
      await logTime(a, jobId, "Finish", 30); // quoted at zero minutes
      await markDone(a, jobId);
      const { closeout } = await json(await closeOut(a, jobId));
      const stages = closeout.snapshot.closeout.stages;
      expect(stages).toMatchObject([
        { stage: "Design", quotedMinutes: 60, actualMinutes: 0, ratio: 0 },
        { stage: "Finish", quotedMinutes: 0, actualMinutes: 30, ratio: null },
        { stage: "Carving", quotedMinutes: 0, actualMinutes: 45, ratio: null },
      ]);
    });
  });
});

describe("how the job is going", () => {
  it("is worked by the engine on the job, and goes away with a cancel", async () => {
    const { jobId } = await aJob(a, "Going along");
    let job = await detail(a, jobId);
    expect(job.progress.closeout.totalActualMinutes).toBe(0);
    expect(job.progress.check).toBeNull();
    await logTime(a, jobId, "Design", 30);
    job = await detail(a, jobId);
    expect(job.progress.check.minutes).toBe(30);
    expect(job.progress.check.overheadPerHourCents).toBe(1375);
    expect(job.progress.check.wantedPayPerHourCents).toBe(5729);
    expect(job.progress.closeout.stages[0]).toMatchObject({ stage: "Design", actualMinutes: 30 });
    expect((await setStatus(a, jobId, "cancelled")).status).toBe(200);
    expect((await detail(a, jobId)).progress).toBeNull();
  });

  it("does not count a replaced time entry", async () => {
    const { jobId } = await aJob(a, "Fixed entry");
    await logTime(a, jobId, "Design", 30);
    const before = (await detail(a, jobId)).entries[0];
    const fixId = newId();
    const fixRoute = await import("@/app/api/v1/jobs/[id]/time-entries/[entryId]/replace/route");
    const res = await call(
      fixRoute.POST,
      `/api/v1/jobs/${jobId}/time-entries/${before.id}/replace`,
      {
        token: a,
        params: ctx(jobId, { entryId: before.id }),
        body: { clientId: fixId, stage: "Design", minutes: 45 },
        headers: { "idempotency-key": fixId },
      },
    );
    expect(res.status).toBe(201);
    expect((await detail(a, jobId)).progress.closeout.totalActualMinutes).toBe(45);
  });
});

describe("what a closed job taught", () => {
  it("offers nothing for a quote with no kind of work, and says so", async () => {
    const before = await count("app.suggestions");
    const { body } = await closedJob(null, "No kind at all");
    expect(body.lessons).toEqual({ kind: null, offers: [], notes: null, multipliers: [] });
    expect(await count("app.suggestions")).toBe(before);
  });

  it("offers a suggestion once three jobs of the kind are closed, with the jobs behind it", async () => {
    const kindId = await kindWith("Dining table", ["Design", "Milling", "Finish"]);
    const one = await closedJob(kindId, "Table one"); // Milling 195 of 150 = 1.3
    expect(one.body.lessons.offers).toEqual([]);
    expect(one.body.lessons.notes).toMatchObject({
      jobCount: 1,
      minJobs: 3,
      tooFew: [
        { stage: "Design", jobCount: 1 },
        { stage: "Milling", jobCount: 1 },
      ],
    });
    const two = await closedJob(kindId, "Table two");
    expect(two.body.lessons.offers).toEqual([]);
    const three = await closedJob(kindId, "Table three");
    const offers = three.body.lessons.offers;
    expect(offers).toHaveLength(1); // Design ran on the quote: nothing to say there
    expect(offers[0]).toMatchObject({
      kindId,
      kindName: "Dining table",
      stage: "Milling",
      multiplier: 1.3,
      status: "offered",
      inUse: null,
    });
    expect(offers[0].jobs.map((j: { title: string }) => j.title)).toEqual([
      "Table one",
      "Table two",
      "Table three",
    ]);
    expect(offers[0].jobs.map((j: { ratio: number }) => j.ratio)).toEqual([1.3, 1.3, 1.3]);
    expect(await count("app.suggestion_jobs where suggestion_id = $1", [offers[0].id])).toBe(3);
    // A suggestion changes nothing by itself.
    expect(await multipliersOf(kindId)).toEqual({});
    const stored = await db.query<{ engine_version: string; status: string }>(
      "select engine_version, status from app.suggestions where id = $1",
      [offers[0].id],
    );
    expect(stored.rows[0]).toEqual({ engine_version: "1.1.0", status: "offered" });
  });

  it("decides: accept writes the multiplier, a repeat changes nothing, another answer is refused", async () => {
    const kindId = await kindWith("Hall bench", ["Design", "Milling"]);
    let last;
    for (const n of ["One", "Two", "Three"]) last = await closedJob(kindId, `Bench ${n}`);
    const [offer] = last!.body.lessons.offers;
    expect(offer.stage).toBe("Milling");

    const res = await decide(member, offer.id, { action: "accept" });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.suggestion).toMatchObject({ status: "accepted", acceptedMultiplier: 1.3 });
    expect(body.lessons.offers).toEqual([]);
    expect(body.lessons.multipliers).toEqual([{ stage: "Milling", multiplier: 1.3 }]);
    expect(await multipliersOf(kindId)).toEqual({ Milling: 1.3 });
    const decided = await db.query<{ status: string; decided_at: Date | null }>(
      "select status, decided_at from app.suggestions where id = $1",
      [offer.id],
    );
    expect(decided.rows[0]!.status).toBe("accepted");
    expect(decided.rows[0]!.decided_at).not.toBeNull();

    expect((await decide(a, offer.id, { action: "accept" })).status).toBe(200); // the same again
    const other = await decide(a, offer.id, { action: "dismiss" });
    expect(other.status).toBe(409);
    expect((await json(other)).error.code).toBe("already_decided");
    expect((await decide(a, offer.id, { action: "edit", multiplier: 2 })).status).toBe(409);
    expect(await multipliersOf(kindId)).toEqual({ Milling: 1.3 });

    // The quote builder reads it from the kind of work.
    const q = await aJob(a, "A quote of the kind", { jobTypeId: kindId });
    const quote = await json(
      await call(getQuote, `/api/v1/quotes/${q.quoteId}`, { token: a, params: ctx(q.quoteId) }),
    );
    expect(quote.quote.jobType.stageMultipliers).toEqual({ Milling: 1.3 });
  });

  it("edits the number, and keeps accepted when the maker types the same number", async () => {
    const kindId = await kindWith("Side table", ["Design", "Milling"]);
    let last;
    for (const n of ["One", "Two", "Three"]) last = await closedJob(kindId, `Side ${n}`);
    const [offer] = last!.body.lessons.offers;
    const res = await decide(a, offer.id, { action: "edit", multiplier: 1.25 });
    expect(res.status).toBe(200);
    expect((await json(res)).suggestion).toMatchObject({
      status: "edited",
      multiplier: 1.3,
      acceptedMultiplier: 1.25,
    });
    expect(await multipliersOf(kindId)).toEqual({ Milling: 1.25 });
    expect((await decide(a, offer.id, { action: "edit", multiplier: 1.25 })).status).toBe(200);
    expect((await decide(a, offer.id, { action: "edit", multiplier: 1.5 })).status).toBe(409);
    expect(await multipliersOf(kindId)).toEqual({ Milling: 1.25 });

    const kind2 = await kindWith("Coffee table", ["Design", "Milling"]);
    let last2;
    for (const n of ["One", "Two", "Three"]) last2 = await closedJob(kind2, `Coffee ${n}`);
    const [offer2] = last2!.body.lessons.offers;
    const same = await decide(a, offer2.id, { action: "edit", multiplier: 1.3 });
    expect((await json(same)).suggestion.status).toBe("accepted");
  });

  it("refuses numbers it cannot use, in plain words, and changes nothing", async () => {
    const kindId = await kindWith("Desk", ["Design", "Milling"]);
    let last;
    for (const n of ["One", "Two", "Three"]) last = await closedJob(kindId, `Desk ${n}`);
    const [offer] = last!.body.lessons.offers;
    for (const body of [
      { action: "edit", multiplier: 0 },
      { action: "edit", multiplier: 0.05 },
      { action: "edit", multiplier: 11 },
      { action: "edit", multiplier: 1.2345 },
      { action: "edit", multiplier: "1.2" },
      { action: "edit" },
      { action: "forget" },
      {},
    ]) {
      const res = await decide(a, offer.id, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((await json(res)).error.message).toBeTruthy();
    }
    expect(await multipliersOf(kindId)).toEqual({});
    expect(
      (await db.query("select status from app.suggestions where id = $1", [offer.id])).rows[0],
    ).toEqual({ status: "offered" });
  });

  it("dismisses without writing a multiplier, and does not offer that number again", async () => {
    const kindId = await kindWith("Shelf", ["Design", "Milling"]);
    let last;
    for (const n of ["One", "Two", "Three"]) last = await closedJob(kindId, `Shelf ${n}`);
    const [offer] = last!.body.lessons.offers;
    const res = await decide(a, offer.id, { action: "dismiss" });
    expect(res.status).toBe(200);
    expect((await json(res)).suggestion).toMatchObject({
      status: "dismissed",
      acceptedMultiplier: null,
    });
    expect(await multipliersOf(kindId)).toEqual({});

    // A fourth job moves nothing (still 1.3): the same number is not offered again.
    const four = await closedJob(kindId, "Shelf Four");
    expect(four.body.lessons.offers).toEqual([]);
    expect(await count("app.suggestions where job_type_id = $1", [kindId])).toBe(1);

    // Jobs that move the number bring a new offer.
    let six;
    for (const n of ["Five", "Six", "Seven", "Eight"]) {
      six = await closedJob(kindId, `Shelf ${n}`, { Design: 60, Milling: 300 });
    }
    const offers = six!.body.lessons.offers;
    expect(offers).toHaveLength(1);
    expect(offers[0].multiplier).not.toBe(1.3);
    expect(await count("app.suggestions where job_type_id = $1", [kindId])).toBe(2);
  });

  it("replaces an undecided offer with a newer one for the same stage, listing only the newest", async () => {
    const kindId = await kindWith("Cabinet", ["Design", "Milling"]);
    for (const n of ["One", "Two", "Three"]) await closedJob(kindId, `Cabinet ${n}`);
    const again = await closedJob(kindId, "Cabinet Four"); // same number: the offer stays
    expect(again.body.lessons.offers).toHaveLength(1);
    expect(again.body.lessons.offers[0].jobs).toHaveLength(4);
    expect(await count("app.suggestions where job_type_id = $1", [kindId])).toBe(1);

    let moved;
    for (const n of ["Five", "Six", "Seven", "Eight"]) {
      moved = await closedJob(kindId, `Cabinet ${n}`, { Design: 60, Milling: 450 });
    }
    expect(moved!.body.lessons.offers).toHaveLength(1);
    expect(moved!.body.lessons.offers[0].multiplier).toBe(2.15);
    expect(await count("app.suggestions where job_type_id = $1", [kindId])).toBe(2);
    // Both rows are undecided, but only the newest is ever listed or can be decided.
    const listed = await json(await call(listSuggestions, "/api/v1/suggestions", { token: a }));
    const mine = listed.kinds.find((k: { kind: { id: string } }) => k.kind.id === kindId);
    expect(mine.offers).toHaveLength(1);
    const old = await db.query<{ id: string }>(
      "select id from app.suggestions where job_type_id = $1 order by created_at limit 1",
      [kindId],
    );
    const refused = await decide(a, old.rows[0]!.id, { action: "accept" });
    expect(refused.status).toBe(409);
    expect((await json(refused)).error.code).toBe("replaced");
    expect(await multipliersOf(kindId)).toEqual({});
  });

  it("does not offer the number already in use, and offers a different one when jobs move it", async () => {
    const kindId = await kindWith("Wardrobe", ["Design", "Milling"]);
    let last;
    for (const n of ["One", "Two", "Three"]) last = await closedJob(kindId, `Wardrobe ${n}`);
    await decide(a, last!.body.lessons.offers[0].id, { action: "accept" });
    const next = await closedJob(kindId, "Wardrobe Four");
    expect(next.body.lessons.offers).toEqual([]);
    expect(next.body.lessons.multipliers).toEqual([{ stage: "Milling", multiplier: 1.3 }]);
    expect(await count("app.suggestions where job_type_id = $1", [kindId])).toBe(1);
  });

  it("says what the engine left out: a job that logged no time on a quoted stage", async () => {
    const kindId = await kindWith("Gate", ["Design", "Milling"]);
    await closedJob(kindId, "Gate One");
    await closedJob(kindId, "Gate Two");
    await closedJob(kindId, "Gate Three");
    const noMilling = await closedJob(kindId, "Gate No Milling", { Design: 60 });
    const { notes, offers } = noMilling.body.lessons;
    expect(offers).toHaveLength(1); // Milling from the three that logged time
    expect(offers[0].jobs).toHaveLength(3);
    expect(notes.skipped).toEqual([
      { stage: "Milling", jobs: [{ id: noMilling.jobId, title: "Gate No Milling" }] },
    ]);
  });

  it("lists suggestions and multipliers for the shop and nobody else", async () => {
    const kindId = await kindWith("Mantel", ["Design", "Milling"]);
    let last;
    for (const n of ["One", "Two", "Three"]) last = await closedJob(kindId, `Mantel ${n}`);
    const offer = last!.body.lessons.offers[0];
    const mine = await json(await call(listSuggestions, "/api/v1/suggestions", { token: member }));
    const row = mine.kinds.find((k: { kind: { id: string } }) => k.kind.id === kindId);
    expect(row.offers[0].id).toBe(offer.id);
    const theirs = await json(await call(listSuggestions, "/api/v1/suggestions", { token: b }));
    expect(JSON.stringify(theirs)).not.toContain(kindId);
    expect((await call(listSuggestions, "/api/v1/suggestions", {})).status).toBe(401);
    // Another shop cannot decide it, and nothing changes.
    for (const id of [offer.id, newId(), "nope"]) {
      const res = await decide(b, id, { action: "accept" });
      expect(res.status).toBe(404);
    }
    expect(
      (await decide(undefined as unknown as string, offer.id, { action: "accept" })).status,
    ).toBe(401);
    expect(await multipliersOf(kindId)).toEqual({});
  });

  it("learns from the shop's own closed jobs of that kind only", async () => {
    // Birch closes three jobs of a kind with the same name: Alder's counts are untouched.
    const birchKind = await kindWith("Dining table", ["Design", "Milling"], b);
    for (const n of ["One", "Two", "Three"]) await closedJob(birchKind, `Birch ${n}`, undefined, b);
    const theirs = await json(await call(listSuggestions, "/api/v1/suggestions", { token: b }));
    expect(theirs.kinds[0].offers).toHaveLength(1);
    const mine = await json(await call(listSuggestions, "/api/v1/suggestions", { token: a }));
    for (const k of mine.kinds) expect(k.kind.id).not.toBe(birchKind);
    expect(
      await count(
        "app.suggestion_jobs sj join app.suggestions s on s.id = sj.suggestion_id where s.job_type_id = $1 and sj.org_id <> s.org_id",
        [birchKind],
      ),
    ).toBe(0);
  });

  it("removes a multiplier, and a repeat changes nothing", async () => {
    const kindId = await kindWith("Armoire", ["Design", "Milling"]);
    let last;
    for (const n of ["One", "Two", "Three"]) last = await closedJob(kindId, `Armoire ${n}`);
    await decide(a, last!.body.lessons.offers[0].id, { action: "accept" });
    expect(await multipliersOf(kindId)).toEqual({ Milling: 1.3 });
    const remove = (token: string, id: string, stage: string) =>
      call(
        removeMultiplierRoute,
        `/api/v1/job-types/${id}/multipliers?stage=${encodeURIComponent(stage)}`,
        {
          method: "DELETE",
          token,
          params: ctx(id),
          body: {},
        },
      );
    expect((await remove(b, kindId, "Milling")).status).toBe(404);
    expect(await multipliersOf(kindId)).toEqual({ Milling: 1.3 });
    const res = await remove(member, kindId, "Milling");
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.removed).toBe(true);
    expect(body.lessons.multipliers).toEqual([]);
    expect(await multipliersOf(kindId)).toEqual({});
    expect((await json(await remove(a, kindId, "Milling"))).removed).toBe(false);
    expect((await remove(a, kindId, "")).status).toBe(400);
    expect((await remove(a, newId(), "Milling")).status).toBe(404);
    // The kind-of-job route never touches the column.
    const patched = await call(patchKind, `/api/v1/job-types/${kindId}`, {
      method: "PATCH",
      token: a,
      params: ctx(kindId),
      body: { name: "Armoire, renamed" },
    });
    expect(patched.status).toBe(200);
  });

  it("does not offer the removed number again for the same number", async () => {
    const kindId = await kindWith("Dresser", ["Design", "Milling"]);
    let last;
    for (const n of ["One", "Two", "Three"]) last = await closedJob(kindId, `Dresser ${n}`);
    await decide(a, last!.body.lessons.offers[0].id, { action: "accept" });
    await call(removeMultiplierRoute, `/api/v1/job-types/${kindId}/multipliers?stage=Milling`, {
      method: "DELETE",
      token: a,
      params: ctx(kindId),
      body: {},
    });
    const next = await closedJob(kindId, "Dresser Four");
    expect(next.body.lessons.offers).toEqual([]); // the maker already decided on 1.3
  });
});

describe("the quote builder's lessons are used once", () => {
  const draftWith = (patch: Record<string, unknown>) => worked("Lessons quote", patch);

  async function newQuote(token = a) {
    const made = await call(addQuote, "/api/v1/quotes", {
      token,
      body: { title: "Lessons quote" },
    });
    return (await json(made)).quote.id as string;
  }
  const save = (id: string, body: unknown, token = a) =>
    call(putDraft, `/api/v1/quotes/${id}/draft`, {
      method: "PUT",
      token,
      params: ctx(id),
      body,
    });
  const read = async (id: string) =>
    (await json(await call(getQuote, `/api/v1/quotes/${id}`, { token: a, params: ctx(id) }))).quote;

  it("keeps which lines had the lessons applied with the draft, only for lines still there", async () => {
    const id = await newQuote();
    // Milling 150 x 1.2 = 180 minutes: $1,125 of the quote's cost moves, so use the engine's price.
    const body = draftWith({
      labour: [
        { id: "l1", stage: "Design", minutes: 60 },
        { id: "l2", stage: "Milling", minutes: 180 },
      ],
      lessonsApplied: { l2: 1.2, gone: 2 },
    });
    let res = await save(id, body);
    expect(res.status).toBe(409);
    res = await save(id, { ...body, expectedPriceCents: (await json(res)).current.priceCents });
    expect(res.status).toBe(200);
    const quote = await read(id);
    expect(quote.version.input.lessonsApplied).toEqual({ l2: 1.2 });
    // The engine ignores it: the stored result is the same as without it.
    expect(quote.version.result.labourMinutes).toBe(240);

    // Saving again without the mark drops it (the draft is what the screen says it is).
    const plain = {
      ...body,
      lessonsApplied: undefined,
      expectedPriceCents: quote.version.result.priceCents,
    };
    expect((await save(id, plain)).status).toBe(200);
    expect((await read(id)).version.input.lessonsApplied).toBeUndefined();
  });

  it("refuses marks that are not numbers, and changes nothing", async () => {
    const id = await newQuote();
    for (const lessonsApplied of [{ l2: "1.2" }, { l2: 0 }, { l2: -1 }, { l2: 5000 }, [1]]) {
      const res = await save(id, draftWith({ lessonsApplied }));
      expect(res.status, JSON.stringify(lessonsApplied)).toBe(400);
    }
  });

  it("carries the marks into a new version of a sent quote", async () => {
    const id = await newQuote();
    const body = draftWith({ lessonsApplied: { l2: 1.2 } });
    expect((await save(id, body)).status).toBe(200);
    const fp = (
      await db.query<{ fingerprint: string }>(
        "select fingerprint from app.quote_versions where quote_id = $1 order by version_no desc limit 1",
        [id],
      )
    ).rows[0]!.fingerprint;
    expect(
      (
        await call(sendRoute, `/api/v1/quotes/${id}/send`, {
          token: a,
          params: ctx(id),
          body: { fingerprint: fp },
          headers: key(),
        })
      ).status,
    ).toBe(201);
    const next = await call(versionsRoute, `/api/v1/quotes/${id}/versions`, {
      token: a,
      params: ctx(id),
      body: {},
      headers: key(),
    });
    expect(next.status).toBe(201);
    expect((await read(id)).version.input.lessonsApplied).toEqual({ l2: 1.2 });
  });

  it("does not change the fingerprint: the same quote with and without the mark is the same version", async () => {
    const id = await newQuote();
    expect((await save(id, draftWith({}))).status).toBe(200);
    const fp = async () =>
      (
        await db.query<{ fingerprint: string }>(
          "select fingerprint from app.quote_versions where quote_id = $1 order by version_no desc limit 1",
          [id],
        )
      ).rows[0]!.fingerprint;
    const plain = await fp();
    expect((await save(id, draftWith({ lessonsApplied: { l2: 1.2 } }))).status).toBe(200);
    expect(await fp()).toBe(plain);
  });
});

describe("suggestions that hold: judged against the maker's own estimate", () => {
  /** The maker types 150 minutes of milling; with a lesson, the quote holds 150 x lesson. */
  const lessoned = (lesson: number, quoted: number) => ({
    labour: [
      { id: "l1", stage: "Design", minutes: 60 },
      { id: "l2", stage: "Milling", minutes: quoted },
    ],
    lessonsApplied: { l2: lesson },
    rawMinutes: { l2: 150 },
  });

  async function closedWith(
    kindId: string,
    title: string,
    milling: number,
    patch: Record<string, unknown> = {},
  ) {
    // Many quotes in one test: a fresh limiter for each, as each test gets one.
    setRateLimiterForTests(new MemoryRateLimiter());
    const { jobId } = await aJob(a, title, { jobTypeId: kindId, ...patch });
    await logTime(a, jobId, "Design", 60);
    await logTime(a, jobId, "Milling", milling);
    await markDone(a, jobId);
    const res = await closeOut(a, jobId);
    expect(res.status).toBe(201);
    return { jobId, body: await json(res) };
  }

  it("offers 1.6, keeps it while jobs match it, never offers to remove it, and offers 1.3 when the work speeds up", async () => {
    const kindId = await kindWith("Hutch", ["Design", "Milling"]);

    // 1. Three jobs quoted with no lesson: 150 minutes typed, 240 taken (1.6 times).
    let last;
    for (const n of ["One", "Two", "Three"]) last = await closedWith(kindId, `Hutch ${n}`, 240);
    expect(last!.body.lessons.offers).toHaveLength(1);
    const offer = last!.body.lessons.offers[0];
    expect(offer).toMatchObject({ stage: "Milling", multiplier: 1.6, inUse: null });
    expect(offer.jobs.map((j: { ratio: number }) => j.ratio)).toEqual([1.6, 1.6, 1.6]);
    // Design took what was estimated: within 5% of no multiplier, so nothing is offered for it.
    expect(last!.body.lessons.offers.map((o: { stage: string }) => o.stage)).toEqual(["Milling"]);

    // 2. The maker accepts: the number is written as it is.
    expect((await decide(a, offer.id, { action: "accept" })).status).toBe(200);
    expect(await multipliersOf(kindId)).toEqual({ Milling: 1.6 });

    // 3. Three more jobs quoted with the lesson (150 x 1.6 = 240), taking about what was quoted.
    for (const [n, milling] of [
      ["Four", 236],
      ["Five", 245],
      ["Six", 240],
    ] as const) {
      const closed = await closedWith(kindId, `Hutch ${n}`, milling, lessoned(1.6, 240));
      expect(closed.body.lessons.offers, n).toEqual([]);
      expect(closed.body.lessons.multipliers).toEqual([{ stage: "Milling", multiplier: 1.6 }]);
      // The close-out keeps the maker's own estimate, exactly as typed.
      expect(closed.body.closeout.snapshot.v).toBe(2);
      expect(closed.body.closeout.snapshot.rawMinutesByStage).toEqual({ Design: 60, Milling: 150 });
      expect(closed.body.closeout.snapshot.closeout.stages[1]).toMatchObject({
        stage: "Milling",
        quotedMinutes: 240,
      });
    }
    // Nothing was offered and nothing offers to take the lesson away.
    expect(await count("app.suggestions where job_type_id = $1", [kindId])).toBe(1);
    const listed = await json(await call(listSuggestions, "/api/v1/suggestions", { token: a }));
    const hutch = listed.kinds.find((k: { kind: { id: string } }) => k.kind.id === kindId);
    expect(hutch.offers).toEqual([]);
    expect(hutch.multipliers).toEqual([{ stage: "Milling", multiplier: 1.6 }]);

    // 4. The shop gets faster: seven jobs quoted with the lesson take 195 minutes (1.3 x 150).
    let faster;
    for (const n of ["A", "B", "C", "D", "E", "F", "G"]) {
      faster = await closedWith(kindId, `Hutch fast ${n}`, 195, lessoned(1.6, 240));
    }
    // 13 jobs: seven at 1.3, then 1.573, 1.6, 1.6, 1.6, 1.6, 1.633. The middle one is 1.3.
    const moved = faster!.body.lessons.offers;
    expect(moved).toHaveLength(1);
    expect(moved[0]).toMatchObject({ stage: "Milling", multiplier: 1.3, inUse: 1.6 });
    expect(moved[0].jobs).toHaveLength(13);
    // Accepting writes 1.3 as it is: never 1.6 x 1.3.
    expect((await decide(a, moved[0].id, { action: "accept" })).status).toBe(200);
    expect(await multipliersOf(kindId)).toEqual({ Milling: 1.3 });
  });

  it("reads a close-out made before the estimate was stored, working the estimate back from the frozen quote", async () => {
    const kindId = await kindWith("Settle", ["Design", "Milling"]);
    // Quotes saved before the typed time was kept: the mark, but no rawMinutes. 240 / 1.6 = 150.
    const older = {
      labour: [
        { id: "l1", stage: "Design", minutes: 60 },
        { id: "l2", stage: "Milling", minutes: 240 },
      ],
      lessonsApplied: { l2: 1.6 },
    };
    const jobs = [];
    for (const n of ["One", "Two", "Three"]) {
      jobs.push((await closedWith(kindId, `Settle ${n}`, 240, older)).jobId);
    }
    // Make the close-outs look like version 1 ones, which had no estimate.
    await db.query(
      `update app.closeouts set snapshot = (snapshot - 'rawMinutesByStage') || '{"v": 1}'::jsonb
        where job_id = any($1::uuid[])`,
      [jobs],
    );
    expect(
      await count(
        "app.closeouts where job_id = any($1::uuid[]) and snapshot ? 'rawMinutesByStage'",
        [jobs],
      ),
    ).toBe(0);
    // 240 taken over 150 estimated is 1.6 on every job; judged on the quoted 240 it would be 1.
    const listed = await json(await call(listSuggestions, "/api/v1/suggestions", { token: a }));
    const settle = listed.kinds.find((k: { kind: { id: string } }) => k.kind.id === kindId);
    expect(settle.offers).toHaveLength(1);
    expect(settle.offers[0].multiplier).toBe(1.6);
    expect(settle.offers[0].jobs.map((j: { ratio: number }) => j.ratio)).toEqual([1.6, 1.6, 1.6]);
    // A closed job still reads its old close-out.
    const closedOne = await detail(a, jobs[0]!);
    expect(closedOne.closeout.snapshot.v).toBe(1);
  });

  it("keeps the typed time with the draft only for lines that carry a lesson, and refuses bad ones", async () => {
    const made = await call(addQuote, "/api/v1/quotes", { token: a, body: { title: "Typed" } });
    const id = (await json(made)).quote.id as string;
    const body = worked("Typed", {
      labour: [
        { id: "l1", stage: "Design", minutes: 60 },
        { id: "l2", stage: "Milling", minutes: 180 },
      ],
      lessonsApplied: { l2: 1.2 },
      rawMinutes: { l2: 150, l1: 60, gone: 5 },
    });
    const put = (b: unknown) =>
      call(putDraft, `/api/v1/quotes/${id}/draft`, {
        method: "PUT",
        token: a,
        params: ctx(id),
        body: b,
      });
    let res = await put(body);
    expect(res.status).toBe(409);
    res = await put({ ...body, expectedPriceCents: (await json(res)).current.priceCents });
    expect(res.status).toBe(200);
    const quote = (
      await json(await call(getQuote, `/api/v1/quotes/${id}`, { token: a, params: ctx(id) }))
    ).quote;
    expect(quote.version.input.rawMinutes).toEqual({ l2: 150 });
    for (const rawMinutes of [{ l2: "150" }, { l2: -1 }, { l2: 1.5 }, [150]]) {
      const bad = await put({ ...body, rawMinutes });
      expect(bad.status, JSON.stringify(rawMinutes)).toBe(400);
    }
  });
});
