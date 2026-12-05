// @vitest-environment node
import { sha256Hex, type DbConnection } from "@benchbook/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as addQuote } from "@/app/api/v1/quotes/route";
import { GET as getQuote } from "@/app/api/v1/quotes/[id]/route";
import { PUT as putDraft } from "@/app/api/v1/quotes/[id]/draft/route";
import { POST as sendRoute } from "@/app/api/v1/quotes/[id]/send/route";
import {
  DELETE as linksOff,
  GET as listLinksRoute,
  POST as newLinkRoute,
} from "@/app/api/v1/quotes/[id]/links/route";
import { POST as versionsRoute } from "@/app/api/v1/quotes/[id]/versions/route";
import { POST as closeRoute } from "@/app/api/v1/quotes/[id]/close/route";
import { POST as approveRoute } from "@/app/api/v1/public/quotes/approve/route";
import { GET as getSettings, PUT as putSettings } from "@/app/api/v1/shop/quote-settings/route";
import { PUT as putRate } from "@/app/api/v1/shop-rate/route";
import { POST as shops } from "@/app/api/v1/shops/route";
import { setDbForTests } from "@/server/db";
import { readPublicQuote } from "@/server/public-quote";
import { MemoryRateLimiter, setRateLimiterForTests } from "@/server/rate-limit";
import { APP_URL, call, signIn, startServer, stopServer } from "./harness";

let db: DbConnection;
let a: string; // owner of Alder
let b: string; // owner of Birch
let member: string; // a member (not owner) of Alder
let shopA: string;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as any;
const ctx = (id: string) => ({ id });
let keyCount = 0;
const key = () => ({ "idempotency-key": `test-key-${++keyCount}-${Date.now()}` });

beforeAll(async () => {
  db = await startServer();
  a = await signIn(db, "alder.send@example.com");
  b = await signIn(db, "birch.send@example.com");
  member = await signIn(db, "rowan.send@example.com");
  for (const [token, shopName] of [
    [a, "Alder Send Shop"],
    [b, "Birch Send Shop"],
  ] as const) {
    const res = await call(shops, "/api/v1/shops", {
      token,
      body: { shopName, yourName: "Demo Person", timeZone: "America/New_York" },
    });
    expect(res.status).toBe(201);
    await setRate(token, 5_500_000);
  }
  shopA = (
    await db.query<{ id: string }>(
      "select id from app.organizations where name = 'Alder Send Shop'",
    )
  ).rows[0]!.id;
  const rowan = (
    await db.query<{ id: string }>(
      "select id from app.users where email = 'rowan.send@example.com'",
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
// Each test starts with fresh counters, so many calls by one person never hit the per-person limit.
beforeEach(() => setRateLimiterForTests(new MemoryRateLimiter()));

async function setRate(token: string, payWantedYearCents: number) {
  const res = await call(putRate, "/api/v1/shop-rate", {
    method: "PUT",
    token,
    body: {
      overheadLines: [{ id: "overhead", name: "Overhead", monthlyCents: 110_000 }],
      payWantedYearCents,
      weeksPerYear: 48,
      hoursPerWeek: 40,
      billablePercent: 50,
    },
  });
  expect(res.status).toBe(200);
}

/** The worked example: $615.20, deposit $307.60, with two customer lines. */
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
  customerLines: [
    { description: "A walnut dining table", quantity: 1, unit: "table" },
    { description: "Delivery and setup" },
  ],
  expectedPriceCents: 61520,
  ...patch,
});

/** A draft quote with the worked example saved on it. */
async function draft(token: string, title: string, patch: Record<string, unknown> = {}) {
  const made = await call(addQuote, "/api/v1/quotes", { token, body: { title } });
  expect(made.status).toBe(201);
  const id = (await json(made)).quote.id as string;
  const saved = await call(putDraft, `/api/v1/quotes/${id}/draft`, {
    method: "PUT",
    token,
    params: ctx(id),
    body: worked(title, patch),
  });
  expect(saved.status).toBe(200);
  return id;
}

async function fingerprintOf(quoteId: string): Promise<string> {
  const r = await db.query<{ fingerprint: string }>(
    "select fingerprint from app.quote_versions where quote_id = $1 order by version_no desc limit 1",
    [quoteId],
  );
  return r.rows[0]!.fingerprint;
}

const send = (token: string, id: string, fingerprint: string, headers: object = key()) =>
  call(sendRoute, `/api/v1/quotes/${id}/send`, {
    token,
    params: ctx(id),
    body: { fingerprint },
    headers: headers as Record<string, string>,
  });

/** Sends a fresh draft; returns the quote id, the token and the answer. */
async function sent(token: string, title: string) {
  const id = await draft(token, title);
  const res = await send(token, id, await fingerprintOf(id));
  expect(res.status).toBe(201);
  const body = await json(res);
  const linkToken = (body.link.url as string).split("/q/")[1]!;
  return { id, token: linkToken, body };
}

const approve = (body: unknown, headers: Record<string, string> = {}) =>
  call(approveRoute, "/api/v1/public/quotes/approve", { body, headers });

/** Every row of every table in `app`, as text (PGlite runs as superuser). */
async function everyRowText(): Promise<string> {
  const tables = await db.query<{ table_name: string }>(
    "select table_name from information_schema.tables where table_schema = 'app' and table_type = 'BASE TABLE'",
  );
  let all = "";
  for (const t of tables.rows) {
    const r = await db.query<{ row: string }>(
      `select to_jsonb(x)::text as row from app.${t.table_name} x`,
    );
    all += r.rows.map((row) => row.row).join("\n");
  }
  return all;
}

describe("sending a quote", () => {
  it("writes exactly what the recipe says, in one go", async () => {
    const id = await draft(a, "Walnut dining table");
    const fp = await fingerprintOf(id);
    const res = await send(a, id, fp);
    expect(res.status).toBe(201);
    const body = await json(res);

    // The link: from APP_URL, a 43-character token, shown now.
    expect(body.link.shownNow).toBe(true);
    expect(body.link.url).toMatch(new RegExp(`^${APP_URL}/q/[A-Za-z0-9_-]{43}$`));
    const token = (body.link.url as string).split("/q/")[1]!;
    expect(body.quote.status).toBe("sent");
    expect(body.quote.version.isDraft).toBe(false);

    // The version is frozen and the quote is sent.
    const v = await db.query<{ id: string; sent_at: Date | null; price_cents: number }>(
      "select id, sent_at, price_cents from app.quote_versions where quote_id = $1",
      [id],
    );
    expect(v.rows).toHaveLength(1);
    expect(v.rows[0]!.sent_at).not.toBeNull();
    const versionId = v.rows[0]!.id;

    // The customer's copy: exactly its columns, lines with only allowed keys, numbers equal the version's.
    const pq = await db.query<Record<string, unknown>>(
      "select * from app.public_quotes where quote_version_id = $1",
      [versionId],
    );
    expect(pq.rows).toHaveLength(1);
    const copy = pq.rows[0]!;
    expect(Object.keys(copy).sort()).toEqual([
      "change_reason",
      "consent_wording",
      "created_at",
      "deposit_cents",
      "earlier_total_cents",
      "fingerprint",
      "id",
      "lines",
      "org_id",
      "payment_link",
      "quote_title",
      "quote_version_id",
      "shop_name",
      "total_cents",
    ]);
    expect(copy).toMatchObject({
      shop_name: "Alder Send Shop",
      quote_title: "Walnut dining table",
      total_cents: 61520,
      deposit_cents: 30760,
      payment_link: null,
      fingerprint: fp,
      // A first quote, not a change to a job.
      change_reason: null,
      earlier_total_cents: null,
    });
    expect(copy.lines).toEqual([
      { description: "A walnut dining table", quantity: 1, unit: "table" },
      { description: "Delivery and setup" },
    ]);
    for (const line of copy.lines as Record<string, unknown>[]) {
      for (const k of Object.keys(line)) expect(["description", "quantity", "unit"]).toContain(k);
    }
    expect(copy.consent_wording).toBe(
      "By typing my name and tapping Approve, I accept this quote from Alder Send Shop for Walnut dining table, at a price of $615.20, with a deposit of $307.60 to start.",
    );

    // The link: only the hash, an expiry 30 days out (the shop's default).
    const links = await db.query<{
      token_hash: string;
      expires_at: Date;
      created_at: Date;
      revoked_at: Date | null;
    }>(
      "select token_hash, expires_at, created_at, revoked_at from app.share_links where quote_version_id = $1",
      [versionId],
    );
    expect(links.rows).toHaveLength(1);
    expect(links.rows[0]!.token_hash).toBe(sha256Hex(token));
    expect(links.rows[0]!.revoked_at).toBeNull();
    const days =
      (links.rows[0]!.expires_at.getTime() - links.rows[0]!.created_at.getTime()) / 86_400_000;
    expect(days).toBe(30);
    expect(body.link.expiresAt).toBe(links.rows[0]!.expires_at.toISOString());

    // The customer can read it.
    const read = await readPublicQuote(token);
    expect(read).toMatchObject({
      shopName: "Alder Send Shop",
      title: "Walnut dining table",
      totalCents: 61520,
      depositCents: 30760,
      fingerprint: fp,
      approvedAt: null,
      shopTimeZone: "America/New_York",
    });
    // The zone is the shop's own setting, read when the page is opened.
    await db.query("update app.organizations set time_zone = 'Pacific/Honolulu' where id = $1", [
      shopA,
    ]);
    expect((await readPublicQuote(token))!.shopTimeZone).toBe("Pacific/Honolulu");
    await db.query("update app.organizations set time_zone = 'America/New_York' where id = $1", [
      shopA,
    ]);

    // One event with counts and codes only.
    const ev = await db.query<{ props: unknown }>(
      "select props from app.events where org_id = $1 and name = 'quote_sent'",
      [shopA],
    );
    expect(ev.rows.at(-1)!.props).toEqual({
      version_no: 1,
      is_change: false,
      line_count: 2,
      has_deposit: true,
      has_payment_link: false,
      valid_days: 30,
    });
  });

  it("uses the shop's payment link and link length, and the title when there are no lines", async () => {
    const saved = await call(putSettings, "/api/v1/shop/quote-settings", {
      method: "PUT",
      token: a,
      body: { paymentLink: "https://pay.example.com/alder", quoteValidDays: 7 },
    });
    expect(saved.status).toBe(200);
    const id = await draft(a, "Hall bench", { customerLines: [] });
    const res = await send(a, id, await fingerprintOf(id));
    expect(res.status).toBe(201);
    const pq = await db.query<{ lines: unknown; payment_link: string }>(
      `select pq.lines, pq.payment_link from app.public_quotes pq
         join app.quote_versions v on v.id = pq.quote_version_id where v.quote_id = $1`,
      [id],
    );
    expect(pq.rows[0]).toEqual({
      lines: [{ description: "Hall bench" }],
      payment_link: "https://pay.example.com/alder",
    });
    const l = await db.query<{ days: number }>(
      `select extract(epoch from (l.expires_at - l.created_at))::int / 86400 as days
         from app.share_links l join app.quote_versions v on v.id = l.quote_version_id
        where v.quote_id = $1`,
      [id],
    );
    expect(l.rows[0]!.days).toBe(7);
    await call(putSettings, "/api/v1/shop/quote-settings", {
      method: "PUT",
      token: a,
      body: { paymentLink: null, quoteValidDays: 30 },
    });
  });

  it("is refused for a quote already sent, and needs an Idempotency-Key", async () => {
    const { id } = await sent(a, "Sent twice");
    const again = await send(a, id, await fingerprintOf(id));
    expect(again.status).toBe(409);
    expect((await json(again)).error.code).toBe("already_sent");
    const noKey = await send(a, id, await fingerprintOf(id), {});
    expect(noKey.status).toBe(400);
    expect((await json(noKey)).error.code).toBe("idempotency_key_needed");
    const links = await db.query(
      `select 1 from app.share_links l join app.quote_versions v on v.id = l.quote_version_id where v.quote_id = $1`,
      [id],
    );
    expect(links.rowCount).toBe(1);
  });

  it("is a plain 404 for another shop's quote, and sends nothing", async () => {
    const id = await draft(a, "Alder private");
    const res = await send(b, id, await fingerprintOf(id));
    expect(res.status).toBe(404);
    const v = await db.query<{ sent_at: Date | null }>(
      "select sent_at from app.quote_versions where quote_id = $1",
      [id],
    );
    expect(v.rows[0]!.sent_at).toBeNull();
    expect((await send(a, "not-an-id", "0".repeat(64))).status).toBe(404);
  });

  it("is refused when the stored fingerprint does not match the stored contents", async () => {
    const id = await draft(a, "Tampered");
    const fp = await fingerprintOf(id);
    // Something changed the stored lines without a new fingerprint.
    await db.query(
      `update app.quote_versions set customer_lines = '[{"description":"Something else"}]'::jsonb where quote_id = $1`,
      [id],
    );
    const res = await send(a, id, fp);
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("fingerprint_mismatch");
    const v = await db.query<{ sent_at: Date | null }>(
      "select sent_at from app.quote_versions where quote_id = $1",
      [id],
    );
    expect(v.rows[0]!.sent_at).toBeNull();
    const pq = await db.query(
      "select 1 from app.public_quotes pq join app.quote_versions v on v.id = pq.quote_version_id where v.quote_id = $1",
      [id],
    );
    expect(pq.rowCount).toBe(0);
  });

  it("is refused when the quote changed since the preview, and for $0.00", async () => {
    const id = await draft(a, "Changed since preview");
    const res = await send(a, id, "a".repeat(64));
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("quote_changed");
    const empty = (
      await json(await call(addQuote, "/api/v1/quotes", { token: a, body: { title: "Empty" } }))
    ).quote.id;
    const zero = await send(a, empty, await fingerprintOf(empty));
    expect(zero.status).toBe(409);
    expect((await json(zero)).error.code).toBe("nothing_to_send");
  });

  it("answers a repeat with the same key without sending again or showing the link", async () => {
    const id = await draft(a, "Repeat me");
    const fp = await fingerprintOf(id);
    const headers = key();
    const first = await send(a, id, fp, headers);
    const second = await send(a, id, fp, headers);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    const one = await json(first);
    const two = await json(second);
    expect(one.link.url).toMatch(/\/q\//);
    expect(two.link).toEqual({ url: null, expiresAt: one.link.expiresAt, shownNow: false });
    expect(two.quote.id).toBe(id);
    const links = await db.query(
      `select 1 from app.share_links l join app.quote_versions v on v.id = l.quote_version_id where v.quote_id = $1`,
      [id],
    );
    expect(links.rowCount).toBe(1);
    // The stored answer holds no token.
    const token = (one.link.url as string).split("/q/")[1]!;
    const stored = await db.query<{ body: string }>(
      "select response_body::text as body from app.idempotency_keys where key = $1",
      [headers["idempotency-key"]],
    );
    expect(stored.rows[0]!.body).not.toContain(token);
    // The same key with another body is refused.
    const other = await send(a, id, "b".repeat(64), headers);
    expect(other.status).toBe(409);
    expect((await json(other)).error.code).toBe("idempotency_key_reused");
  });
});

describe("links", () => {
  it("makes a new link, lists dates and states only, and turns them all off", async () => {
    const { id, token: first } = await sent(a, "Linked table");
    const made = await call(newLinkRoute, `/api/v1/quotes/${id}/links`, {
      token: a,
      params: ctx(id),
      body: {},
      headers: key(),
    });
    expect(made.status).toBe(201);
    const body = await json(made);
    const second = (body.link.url as string).split("/q/")[1]!;
    expect(second).not.toBe(first);
    expect(await readPublicQuote(first)).not.toBeNull();
    expect(await readPublicQuote(second)).not.toBeNull();

    const listed = await json(
      await call(listLinksRoute, `/api/v1/quotes/${id}/links`, { token: a, params: ctx(id) }),
    );
    expect(listed.links).toHaveLength(2);
    for (const l of listed.links) {
      expect(Object.keys(l).sort()).toEqual([
        "createdAt",
        "expiresAt",
        "revokedAt",
        "state",
        "versionNo",
      ]);
      expect(l.state).toBe("live");
    }
    const text = JSON.stringify(listed);
    for (const t of [first, second, sha256Hex(first), sha256Hex(second)]) {
      expect(text).not.toContain(t);
    }

    const off = await call(linksOff, `/api/v1/quotes/${id}/links`, {
      method: "DELETE",
      token: a,
      params: ctx(id),
      body: {},
    });
    expect(off.status).toBe(200);
    const offBody = await json(off);
    expect(offBody.turnedOff).toBe(2);
    expect(offBody.links.map((l: { state: string }) => l.state)).toEqual([
      "turned_off",
      "turned_off",
    ]);
    expect(await readPublicQuote(first)).toBeNull();
    expect(await readPublicQuote(second)).toBeNull();
    const ev = await db.query<{ props: unknown }>(
      "select props from app.events where name = 'quote_links_turned_off' order by occurred_at desc limit 1",
    );
    expect(ev.rows[0]!.props).toEqual({ count: 2 });
  });

  it("repeats a new-link call without making or showing another", async () => {
    const { id } = await sent(a, "Link repeat");
    const headers = key();
    const one = await call(newLinkRoute, `/api/v1/quotes/${id}/links`, {
      token: a,
      params: ctx(id),
      body: {},
      headers,
    });
    const two = await call(newLinkRoute, `/api/v1/quotes/${id}/links`, {
      token: a,
      params: ctx(id),
      body: {},
      headers,
    });
    expect((await json(one)).link.shownNow).toBe(true);
    expect((await json(two)).link).toMatchObject({ url: null, shownNow: false });
    const n = await db.query(
      `select 1 from app.share_links l join app.quote_versions v on v.id = l.quote_version_id where v.quote_id = $1`,
      [id],
    );
    expect(n.rowCount).toBe(2);
  });

  it("cannot make a link for a draft", async () => {
    const id = await draft(a, "Not sent yet");
    const res = await call(newLinkRoute, `/api/v1/quotes/${id}/links`, {
      token: a,
      params: ctx(id),
      body: {},
      headers: key(),
    });
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("quote_not_sent");
  });
});

describe("the customer's page and approval", () => {
  it("gives the same answer for an expired, turned-off, unknown and malformed link", async () => {
    const expired = await sent(a, "Expired one");
    await db.query(
      `update app.share_links set expires_at = now() - interval '1 minute', created_at = now() - interval '2 days'
        where token_hash = $1`,
      [sha256Hex(expired.token)],
    );
    const off = await sent(a, "Off one");
    await call(linksOff, `/api/v1/quotes/${off.id}/links`, {
      method: "DELETE",
      token: a,
      params: ctx(off.id),
      body: {},
    });
    const unknown = "Z".repeat(43);
    const malformed = ["short", "x".repeat(44), "has space in it 000000000000000000000000000", ""];

    for (const t of [expired.token, off.token, unknown, ...malformed]) {
      expect(await readPublicQuote(t)).toBeNull();
    }
    const fp = await fingerprintOf(expired.id);
    const answers = [];
    for (const t of [expired.token, off.token, unknown, ...malformed]) {
      const res = await approve(
        { token: t, fingerprint: fp, typedName: "Pat Example" },
        { "x-forwarded-for": `192.0.2.${10 + answers.length}` },
      );
      answers.push({ status: res.status, body: await json(res) });
    }
    for (const answer of answers) {
      expect(answer).toEqual({
        status: 404,
        body: {
          error: {
            code: "link_not_active",
            message: "This link is not active. Ask the shop for a new one.",
          },
        },
      });
    }
    expect((await db.query("select 1 from app.approvals")).rowCount).toBe(0);
  });

  it("answers a malformed link without touching the database", async () => {
    const broken = {
      driver: "pglite",
      query: () => Promise.reject(new Error("the database must not be called")),
      exec: () => Promise.reject(new Error("the database must not be called")),
      tx: () => Promise.reject(new Error("the database must not be called")),
      close: () => Promise.resolve(),
    } as unknown as DbConnection;
    setDbForTests(broken);
    try {
      expect(await readPublicQuote("not a token")).toBeNull();
      const res = await approve(
        { token: "not-a-token", fingerprint: "0".repeat(64), typedName: "Pat Example" },
        { "x-forwarded-for": "192.0.2.90" },
      );
      expect(res.status).toBe(404);
      expect((await json(res)).error.code).toBe("link_not_active");
    } finally {
      setDbForTests(db);
    }
  });

  it("records the name, address, device and fingerprint, and flips the quote to approved", async () => {
    const { id, token } = await sent(a, "Approve me");
    const fp = await fingerprintOf(id);
    const device = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Demo";
    const res = await approve(
      { token, fingerprint: fp, typedName: "  Pat Example  " },
      { "x-forwarded-for": "198.51.100.200, 203.0.113.77", "user-agent": device },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await json(res);
    expect(body.status).toBe("approved");
    expect(typeof body.approvedAt).toBe("string");

    const row = await db.query<Record<string, unknown>>(
      `select a.typed_name, host(a.ip_address) as ip, a.device, a.fingerprint, a.consent_wording,
              a.share_link_id is not null as has_link
         from app.approvals a join app.quote_versions v on v.id = a.quote_version_id
        where v.quote_id = $1`,
      [id],
    );
    expect(row.rows[0]).toEqual({
      typed_name: "Pat Example",
      ip: "203.0.113.77",
      device,
      fingerprint: fp,
      consent_wording:
        "By typing my name and tapping Approve, I accept this quote from Alder Send Shop for Approve me, at a price of $615.20, with a deposit of $307.60 to start.",
      has_link: true,
    });
    const q = await db.query<{ status: string }>("select status from app.quotes where id = $1", [
      id,
    ]);
    expect(q.rows[0]!.status).toBe("approved");
    expect((await readPublicQuote(token))!.approvedAt).toBe(body.approvedAt);

    // Twice: not an error, the first approval comes back, nothing new is written.
    const again = await approve(
      { token, fingerprint: fp, typedName: "Someone Else" },
      { "x-forwarded-for": "203.0.113.78" },
    );
    expect(again.status).toBe(200);
    expect(await json(again)).toEqual({ status: "already_approved", approvedAt: body.approvedAt });
    const count = await db.query(
      "select 1 from app.approvals a join app.quote_versions v on v.id = a.quote_version_id where v.quote_id = $1",
      [id],
    );
    expect(count.rowCount).toBe(1);

    // The maker's screen data shows who approved and when.
    const detail = await json(
      await call(getQuote, `/api/v1/quotes/${id}`, { token: a, params: ctx(id) }),
    );
    expect(detail.quote.status).toBe("approved");
  });

  it("refuses a stale fingerprint, and an old link once a newer version is sent", async () => {
    const { id, token: v1 } = await sent(a, "Two versions");
    const fp1 = await fingerprintOf(id);
    const started = await call(versionsRoute, `/api/v1/quotes/${id}/versions`, {
      token: a,
      params: ctx(id),
      body: {},
      headers: key(),
    });
    expect(started.status).toBe(201);
    const saved = await call(putDraft, `/api/v1/quotes/${id}/draft`, {
      method: "PUT",
      token: a,
      params: ctx(id),
      body: worked("Two versions", { marginPercent: 35, expectedPriceCents: 66252 }),
    });
    expect(saved.status).toBe(200);
    const fp2 = await fingerprintOf(id);
    expect(fp2).not.toBe(fp1);
    const res = await send(a, id, fp2);
    expect(res.status).toBe(201);
    const v2 = ((await json(res)).link.url as string).split("/q/")[1]!;

    // Version 1's link is not active, with the right fingerprint or any other.
    const old = await approve({ token: v1, fingerprint: fp1, typedName: "Pat Example" });
    expect(old.status).toBe(404);
    expect((await json(old)).error.code).toBe("link_not_active");
    expect(await readPublicQuote(v1)).toBeNull();

    // Version 2's link with version 1's fingerprint: the quote changed.
    const stale = await approve(
      { token: v2, fingerprint: fp1, typedName: "Pat Example" },
      { "x-forwarded-for": "203.0.113.80" },
    );
    expect(stale.status).toBe(409);
    expect((await json(stale)).error.code).toBe("quote_changed");
    expect(
      (
        await db.query(
          "select 1 from app.approvals a join app.quote_versions v on v.id = a.quote_version_id where v.quote_id = $1",
          [id],
        )
      ).rowCount,
    ).toBe(0);
    expect((await readPublicQuote(v2))!.totalCents).toBe(66252);
  });

  it("needs a name of 1 to 200 characters", async () => {
    const { id, token } = await sent(a, "Name rules");
    const fp = await fingerprintOf(id);
    for (const [typedName, address] of [
      ["   ", "203.0.113.90"],
      ["x".repeat(201), "203.0.113.91"],
    ] as const) {
      const res = await approve(
        { token, fingerprint: fp, typedName },
        { "x-forwarded-for": address },
      );
      expect(res.status).toBe(400);
      const body = await json(res);
      expect(body.error.code).toBe("invalid_name");
      expect(body.error.fields.typedName).toContain("200 characters");
    }
    const tooLong = await approve(
      { token, fingerprint: fp, typedName: "x".repeat(1001) },
      { "x-forwarded-for": "203.0.113.92" },
    );
    expect(tooLong.status).toBe(400);
    expect(
      (
        await db.query(
          "select 1 from app.approvals a join app.quote_versions v on v.id = a.quote_version_id where v.quote_id = $1",
          [id],
        )
      ).rowCount,
    ).toBe(0);
  });

  it("allows 10 tries in 10 minutes per address, then answers 429", async () => {
    setRateLimiterForTests(new MemoryRateLimiter());
    const body = { token: "Q".repeat(43), fingerprint: "0".repeat(64), typedName: "Pat Example" };
    for (let i = 0; i < 10; i++) {
      const res = await approve(body, { "x-forwarded-for": "192.0.2.200" });
      expect(res.status).toBe(404);
    }
    const blocked = await approve(body, { "x-forwarded-for": "192.0.2.200" });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    const elsewhere = await approve(body, { "x-forwarded-for": "192.0.2.201" });
    expect(elsewhere.status).toBe(404);
    setRateLimiterForTests(new MemoryRateLimiter());
  });

  it("refuses a cross-site approval", async () => {
    const res = await call(approveRoute, "/api/v1/public/quotes/approve", {
      body: { token: "Q".repeat(43), fingerprint: "0".repeat(64), typedName: "Pat Example" },
      headers: { "sec-fetch-site": "cross-site", "x-forwarded-for": "192.0.2.210" },
    });
    expect(res.status).toBe(403);
  });
});

describe("changing a sent quote", () => {
  it("starts a draft copy at today's rate and leaves the sent version untouched", async () => {
    const { id, token } = await sent(a, "Copy me");
    const before = await db.query<{ row: string }>(
      "select to_jsonb(v)::text as row from app.quote_versions v where quote_id = $1 and version_no = 1",
      [id],
    );
    const beforeLines = await db.query<{ row: string }>(
      `select to_jsonb(l)::text as row from app.quote_lines l join app.quote_versions v on v.id = l.quote_version_id
        where v.quote_id = $1 and v.version_no = 1 order by l.position`,
      [id],
    );
    await setRate(a, 6_000_000); // a new shop rate: the copy is repriced
    const res = await call(versionsRoute, `/api/v1/quotes/${id}/versions`, {
      token: a,
      params: ctx(id),
      body: {},
      headers: key(),
    });
    await setRate(a, 5_500_000);
    expect(res.status).toBe(201);
    const { quote, linksTurnedOff } = await json(res);
    expect(linksTurnedOff).toBe(1);
    expect(quote.status).toBe("draft");
    expect(quote.version).toMatchObject({ versionNo: 2, isDraft: true, sentAt: null });
    expect(quote.version.customerLines).toEqual([
      { description: "A walnut dining table", quantity: 1, unit: "table" },
      { description: "Delivery and setup", quantity: null, unit: null },
    ]);
    expect(quote.version.input.shopRateCents).not.toBe(7104);
    expect({ ...quote.version.input, shopRateCents: 7104 }.materials).toEqual(
      worked("x").materials,
    );
    expect(quote.version.result.priceCents).not.toBe(61520);
    expect(quote.earlierVersions).toHaveLength(1);
    expect(quote.earlierVersions[0]).toMatchObject({ versionNo: 1, priceCents: 61520 });

    const after = await db.query<{ row: string }>(
      "select to_jsonb(v)::text as row from app.quote_versions v where quote_id = $1 and version_no = 1",
      [id],
    );
    const afterLines = await db.query<{ row: string }>(
      `select to_jsonb(l)::text as row from app.quote_lines l join app.quote_versions v on v.id = l.quote_version_id
        where v.quote_id = $1 and v.version_no = 1 order by l.position`,
      [id],
    );
    expect(after.rows).toEqual(before.rows);
    expect(afterLines.rows).toEqual(beforeLines.rows);
    expect(await readPublicQuote(token)).toBeNull();

    // A second start is refused: the newest version is already a draft.
    const again = await call(versionsRoute, `/api/v1/quotes/${id}/versions`, {
      token: a,
      params: ctx(id),
      body: {},
      headers: key(),
    });
    expect(again.status).toBe(409);
    expect((await json(again)).error.code).toBe("already_draft");
  });
});

describe("settling by hand", () => {
  const close = (token: string, id: string, outcome: string) =>
    call(closeRoute, `/api/v1/quotes/${id}/close`, { token, params: ctx(id), body: { outcome } });

  it("marks approved with no customer approval row, keeps the links, and says who and when", async () => {
    const { id, token } = await sent(a, "Yes in person");
    const res = await close(a, id, "approved");
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.quote.status).toBe("approved");
    expect(body.sent.approval).toBeNull();
    expect(body.sent.closedByHand).toMatchObject({ outcome: "approved", by: "Demo Person" });
    expect(
      (
        await db.query(
          "select 1 from app.approvals a join app.quote_versions v on v.id = a.quote_version_id where v.quote_id = $1",
          [id],
        )
      ).rowCount,
    ).toBe(0);
    expect(await readPublicQuote(token)).not.toBeNull();
    const audit = await db.query<{ actor: string | null }>(
      `select actor_user_id::text as actor from app.audit_log
        where table_name = 'quotes' and row_id = $1 and 'status' = any (changed_columns)
        order by at desc limit 1`,
      [id],
    );
    expect(audit.rows[0]!.actor).not.toBeNull();
    // Already approved: cannot be approved or declined again.
    expect((await close(a, id, "approved")).status).toBe(409);
    expect((await close(a, id, "declined")).status).toBe(409);
  });

  it("marks declined or cancelled and turns the links off", async () => {
    const no = await sent(a, "They said no");
    const declined = await close(a, no.id, "declined");
    expect(declined.status).toBe(200);
    expect((await json(declined)).quote.status).toBe("declined");
    expect(await readPublicQuote(no.token)).toBeNull();

    const gone = await sent(a, "Withdrawn");
    const cancelled = await close(a, gone.id, "cancelled");
    expect(cancelled.status).toBe(200);
    expect((await json(cancelled)).quote.status).toBe("cancelled");
    expect(await readPublicQuote(gone.token)).toBeNull();
    expect((await close(a, gone.id, "cancelled")).status).toBe(409);

    const neverSent = await draft(a, "Never sent");
    const refused = await close(a, neverSent, "cancelled");
    expect(refused.status).toBe(409);
    expect((await json(refused)).error.code).toBe("quote_not_sent");
    expect((await close(a, neverSent, "maybe")).status).toBe(400);

    const ev = await db.query<{ props: unknown }>(
      "select props from app.events where name = 'quote_closed_by_hand' order by occurred_at",
    );
    expect(ev.rows.map((r) => r.props)).toContainEqual({ outcome: "declined", from: "sent" });
  });
});

describe("two shops", () => {
  it("B cannot send, link, list, turn off, change or settle A's quote", async () => {
    const id = await draft(a, "Alder only quote");
    expect((await send(b, id, await fingerprintOf(id))).status).toBe(404);
    const { id: sentId, token } = await sent(a, "Alder sent quote");
    const tries = [
      call(newLinkRoute, `/api/v1/quotes/${sentId}/links`, {
        token: b,
        params: ctx(sentId),
        body: {},
        headers: key(),
      }),
      call(listLinksRoute, `/api/v1/quotes/${sentId}/links`, { token: b, params: ctx(sentId) }),
      call(linksOff, `/api/v1/quotes/${sentId}/links`, {
        method: "DELETE",
        token: b,
        params: ctx(sentId),
        body: {},
      }),
      call(versionsRoute, `/api/v1/quotes/${sentId}/versions`, {
        token: b,
        params: ctx(sentId),
        body: {},
        headers: key(),
      }),
      call(closeRoute, `/api/v1/quotes/${sentId}/close`, {
        token: b,
        params: ctx(sentId),
        body: { outcome: "cancelled" },
      }),
    ];
    for (const res of await Promise.all(tries)) expect(res.status).toBe(404);
    expect(await readPublicQuote(token)).not.toBeNull();
    const q = await db.query<{ status: string; versions: number; links: number }>(
      `select q.status,
              (select count(*)::int from app.quote_versions v where v.quote_id = q.id) as versions,
              (select count(*)::int from app.share_links l join app.quote_versions v on v.id = l.quote_version_id
                where v.quote_id = q.id) as links
         from app.quotes q where q.id = $1`,
      [sentId],
    );
    expect(q.rows[0]).toEqual({ status: "sent", versions: 1, links: 1 });
  });
});

describe("shop settings for sending", () => {
  it("takes an https payment link and a number of days, and refuses anything else", async () => {
    const ok = await call(putSettings, "/api/v1/shop/quote-settings", {
      method: "PUT",
      token: a,
      body: { paymentLink: "  https://pay.example.com/alder?x=1  ", quoteValidDays: 14 },
    });
    expect(ok.status).toBe(200);
    expect((await json(ok)).settings).toEqual({
      paymentLink: "https://pay.example.com/alder?x=1",
      quoteValidDays: 14,
    });
    for (const [paymentLink, field] of [
      ["http://pay.example.com", "must start with https://"],
      ["https://pay example.com", "spaces"],
      ["https://user:secret@pay.example.com", "user name or password"],
      ["javascript:alert(1)", "must start with https://"],
      [`https://pay.example.com/${"x".repeat(500)}`, "at most 500"],
    ]) {
      const res = await call(putSettings, "/api/v1/shop/quote-settings", {
        method: "PUT",
        token: a,
        body: { paymentLink, quoteValidDays: 14 },
      });
      expect(res.status, paymentLink).toBe(400);
      expect((await json(res)).error.fields.paymentLink).toContain(field);
    }
    for (const days of [0, 366, 2.5]) {
      const res = await call(putSettings, "/api/v1/shop/quote-settings", {
        method: "PUT",
        token: a,
        body: { paymentLink: null, quoteValidDays: days },
      });
      expect(res.status).toBe(400);
    }
    const read = await json(await call(getSettings, "/api/v1/shop/quote-settings", { token: a }));
    expect(read.settings.quoteValidDays).toBe(14);
    await call(putSettings, "/api/v1/shop/quote-settings", {
      method: "PUT",
      token: a,
      body: { paymentLink: null, quoteValidDays: 30 },
    });
  });

  it("can be changed only by the shop's owner", async () => {
    const res = await call(putSettings, "/api/v1/shop/quote-settings", {
      method: "PUT",
      token: member,
      body: { paymentLink: null, quoteValidDays: 3 },
    });
    expect(res.status).toBe(403);
    const days = await db.query<{ d: number }>(
      "select quote_valid_days as d from app.organizations where id = $1",
      [shopA],
    );
    expect(days.rows[0]!.d).toBe(30);
  });
});

describe("what is never stored", () => {
  it("no link token appears in any table, and events and the audit log hold no customer text", async () => {
    const { id, token } = await sent(a, "Secret check");
    const made = await json(
      await call(newLinkRoute, `/api/v1/quotes/${id}/links`, {
        token: a,
        params: ctx(id),
        body: {},
        headers: key(),
      }),
    );
    const second = (made.link.url as string).split("/q/")[1]!;
    await approve(
      { token, fingerprint: await fingerprintOf(id), typedName: "Quinn Customer" },
      { "x-forwarded-for": "203.0.113.120" },
    );
    const all = await everyRowText();
    expect(all).not.toContain(token);
    expect(all).not.toContain(second);
    expect(all).toContain(sha256Hex(token)); // only the hash is kept

    const events = JSON.stringify((await db.query("select name, props from app.events")).rows);
    const audit = JSON.stringify((await db.query("select * from app.audit_log")).rows);
    for (const text of [
      token,
      second,
      sha256Hex(token),
      "Quinn Customer",
      "Secret check",
      "Walnut",
      "Alder Send Shop",
      "Pat Example",
      "203.0.113",
    ]) {
      expect(events).not.toContain(text);
      expect(audit).not.toContain(text);
    }
  });
});
