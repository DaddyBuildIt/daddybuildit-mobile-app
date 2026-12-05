// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { POST as shops } from "@/app/api/v1/shops/route";
import {
  api,
  ApiError,
  BytesReply,
  clientAddress,
  created,
  FileReply,
  IDEMPOTENCY_KEEP_DAYS,
  IDEMPOTENCY_KEYS_PER_SWEEP,
  isSameOrigin,
} from "@/server/api";
import { setRateLimiterForTests, type RateLimiter, type Rule } from "@/server/rate-limit";
import { APP_URL, call, signIn, startServer, stopServer } from "./harness";

let db: DbConnection;
let ownerToken: string;
let memberToken: string;

beforeAll(async () => {
  db = await startServer();
  ownerToken = await signIn(db, "owner.demo@example.com");
  await call(shops, "/api/v1/shops", {
    token: ownerToken,
    body: { shopName: "Cedar Demo Shop", yourName: "Owner Demo", timeZone: "America/New_York" },
  });
  // A second person in the same shop (memberships are added by the database owner for now).
  memberToken = await signIn(db, "member.demo@example.com");
  await db.query(
    `insert into app.memberships (org_id, user_id, role)
     select m.org_id, u2.id, 'member' from app.memberships m
     join app.users u1 on u1.id = m.user_id and u1.email = 'owner.demo@example.com'
     join app.users u2 on u2.email = 'member.demo@example.com'`,
  );
});
afterAll(async () => {
  await stopServer(db);
});

// Routes defined only for these tests, the way a builder would write one.
const echo = api.post({
  auth: "none",
  body: z.object({ name: z.string().min(1).max(20) }),
  handler: async ({ body }) => ({ hello: body.name }),
});

const read = api.get({
  auth: "shop",
  query: z.object({ limit: z.coerce.number().int().min(1).max(50).default(10) }),
  handler: async ({ query, shop }) => ({ limit: query.limit, shop: shop.name }),
});

let handlerRuns = 0;
const addCustomer = api.post({
  auth: "shop",
  idempotency: "optional",
  body: z.object({ name: z.string().trim().min(1).max(120), fail: z.boolean().optional() }),
  handler: async ({ body, shop, run }) => {
    handlerRuns++;
    const row = await run(async (tx) => {
      const r = await tx.query<{ id: string; name: string }>(
        "insert into app.customers (org_id, name) values ($1, $2) returning id, name",
        [shop.id, body.name],
      );
      return r.rows[0]!;
    });
    if (body.fail) throw new ApiError(422, "made_up_failure", "This one fails on purpose.");
    return created({ customer: row });
  },
});

const mustHaveKey = api.post({
  auth: "shop",
  idempotency: "required",
  body: z.object({}),
  handler: async () => created({ ok: true }),
});

const customerCount = async (name: string) =>
  (
    await db.query<{ n: number }>("select count(*)::int as n from app.customers where name = $1", [
      name,
    ])
  ).rows[0]!.n;

describe("cross-site requests", () => {
  const req = (headers: Record<string, string>) =>
    new Request(`${APP_URL}/api/v1/x`, { method: "POST", headers });

  it("accepts our own pages and refuses everything else", () => {
    expect(isSameOrigin(req({ "sec-fetch-site": "same-origin" }), APP_URL)).toBe(true);
    expect(isSameOrigin(req({ origin: APP_URL }), APP_URL)).toBe(true);
    expect(isSameOrigin(req({ "sec-fetch-site": "cross-site", origin: APP_URL }), APP_URL)).toBe(
      false,
    );
    expect(isSameOrigin(req({ "sec-fetch-site": "same-site" }), APP_URL)).toBe(false);
    expect(isSameOrigin(req({ "sec-fetch-site": "none" }), APP_URL)).toBe(false);
    expect(isSameOrigin(req({ origin: "https://evil.example" }), APP_URL)).toBe(false);
    expect(isSameOrigin(req({ origin: "null" }), APP_URL)).toBe(false);
    expect(isSameOrigin(req({}), APP_URL)).toBe(false);
  });

  it("refuses a cross-site post before anything else runs", async () => {
    const res = await call(echo, "/api/v1/x", {
      body: { name: "Kim" },
      headers: { "sec-fetch-site": "cross-site", origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: {
        code: "cross_site",
        message: "This request did not come from Benchbook, so it was refused.",
      },
    });
  });

  it("refuses a post with no Origin or Sec-Fetch-Site at all", async () => {
    const res = await call(echo, "/api/v1/x", { body: { name: "Kim" }, bare: true });
    expect(res.status).toBe(403);
  });

  it("refuses a signed-in change from another site even with a valid cookie", async () => {
    const res = await call(addCustomer, "/api/v1/customers", {
      token: ownerToken,
      body: { name: "Cross Site Demo" },
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(res.status).toBe(403);
    expect(await customerCount("Cross Site Demo")).toBe(0);
  });

  it("refuses anything but JSON for a change (a plain form post cannot get through)", async () => {
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data"]) {
      const res = await call(echo, "/api/v1/x", {
        rawBody: '{"name":"Kim"}',
        headers: { "content-type": type },
      });
      expect(res.status, type).toBe(415);
      expect((await res.json()).error.code).toBe("json_only");
    }
  });

  it("does not check reads", async () => {
    const res = await call(read, "/api/v1/r", {
      token: ownerToken,
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(res.status).toBe(200);
  });
});

describe("bodies and parsing", () => {
  it("refuses a body over the limit, by its stated length", async () => {
    const res = await call(echo, "/api/v1/x", {
      rawBody: JSON.stringify({ name: "x".repeat(20_000) }),
    });
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("too_large");
  });

  it("refuses a body over the limit even when no length is stated", async () => {
    const big = new TextEncoder().encode(JSON.stringify({ name: "x".repeat(40_000) }));
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < big.length; i += 1000) c.enqueue(big.slice(i, i + 1000));
        c.close();
      },
    });
    const req = new Request(`${APP_URL}/api/v1/x`, {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();
    const res = await echo(req, { params: Promise.resolve({}) });
    expect(res.status).toBe(413);
  });

  it("refuses text that is not JSON", async () => {
    const res = await call(echo, "/api/v1/x", { rawBody: "{name:" });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("bad_json");
  });

  it("parses the body with the route's schema and names the field with a plain message", async () => {
    const ok = await call(echo, "/api/v1/x", { body: { name: "Kim" } });
    expect(await ok.json()).toEqual({ hello: "Kim" });
    const missing = await call(echo, "/api/v1/x", { body: {} });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({
      error: { code: "invalid", message: "This is needed.", fields: { name: "This is needed." } },
    });
    const long = await call(echo, "/api/v1/x", { body: { name: "x".repeat(21) } });
    expect((await long.json()).error.fields.name).toBe("This is too long or too large.");
  });

  it("parses the query too, before the route uses it", async () => {
    const res = await call(read, "/api/v1/r?limit=500", { token: ownerToken });
    expect(res.status).toBe(400);
    expect((await res.json()).error.fields.limit).toBeDefined();
    const ok = await call(read, "/api/v1/r?limit=5", { token: ownerToken });
    expect(await ok.json()).toEqual({ limit: 5, shop: "Cedar Demo Shop" });
  });

  it("answers the wrong method with 405 in the same error shape", async () => {
    const res = await call(echo, "/api/v1/x", { method: "PUT", body: { name: "Kim" } });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
    expect((await res.json()).error.code).toBe("method_not_allowed");
  });
});

describe("every answer", () => {
  it("is JSON, never cached, success or error", async () => {
    for (const res of [
      await call(echo, "/api/v1/x", { body: { name: "Kim" } }),
      await call(echo, "/api/v1/x", { body: {} }),
      await call(read, "/api/v1/r"),
    ]) {
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    }
  });

  it("maps the database's own rules to plain messages", async () => {
    const frozen = api.post({
      auth: "none",
      handler: async () => {
        throw Object.assign(new Error("quote version 123 was sent and can never be changed"), {
          code: "BB001",
        });
      },
    });
    const res = await call(frozen, "/api/v1/f", { body: {} });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: {
        code: "quote_sent",
        message: "This quote was sent, so it can no longer be changed. Make a new version instead.",
      },
    });
  });

  it("hides unexpected errors and never logs their message (it could hold an email or a code)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const broken = api.post({
        auth: "none",
        handler: async () => {
          throw new Error("secret detail pat.demo@example.com 123456");
        },
      });
      const res = await call(broken, "/api/v1/b", { body: {} });
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({
        error: {
          code: "server_error",
          message: "Something went wrong on our side. Try again in a moment.",
        },
      });
      const logged = JSON.stringify(spy.mock.calls);
      expect(logged).not.toContain("pat.demo@example.com");
      expect(logged).not.toContain("123456");
      expect(logged).not.toContain("secret detail");
    } finally {
      spy.mockRestore();
    }
  });

  it("refuses a signed-out caller on a shop route with 401", async () => {
    const res = await call(read, "/api/v1/r");
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("signed_out");
  });

  it("tells a signed-in person with no shop to set one up", async () => {
    const token = await signIn(db, "noshop.demo@example.com");
    const res = await call(read, "/api/v1/r", { token });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toEqual({
      code: "no_shop",
      message: "Set up your shop first.",
    });
  });
});

describe("Idempotency-Key", () => {
  it("runs a create once: a repeat gets the first answer back, and only one row exists", async () => {
    const opts = {
      token: ownerToken,
      body: { name: "Once Demo" },
      headers: { "idempotency-key": "key-once-0001" },
    };
    const first = await call(addCustomer, "/api/v1/customers", opts);
    expect(first.status).toBe(201);
    const firstBody = await first.json();
    const runsBefore = handlerRuns;
    const second = await call(addCustomer, "/api/v1/customers", opts);
    expect(second.status).toBe(201);
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    expect(await second.json()).toEqual(firstBody);
    expect(handlerRuns).toBe(runsBefore);
    expect(await customerCount("Once Demo")).toBe(1);
  });

  it("treats the same JSON in another key order as the same request", async () => {
    const key = { "idempotency-key": "key-order-0001" };
    await call(addCustomer, "/api/v1/customers", {
      token: ownerToken,
      rawBody: '{"name":"Order Demo","fail":false}',
      headers: key,
    });
    const again = await call(addCustomer, "/api/v1/customers", {
      token: ownerToken,
      rawBody: '{"fail":false,"name":"Order Demo"}',
      headers: key,
    });
    expect(again.headers.get("idempotent-replayed")).toBe("true");
  });

  it("refuses the same key with a different body", async () => {
    const key = { "idempotency-key": "key-diff-0001" };
    await call(addCustomer, "/api/v1/customers", {
      token: ownerToken,
      body: { name: "Diff Demo" },
      headers: key,
    });
    const res = await call(addCustomer, "/api/v1/customers", {
      token: ownerToken,
      body: { name: "Diff Demo 2" },
      headers: key,
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("idempotency_key_reused");
    expect(await customerCount("Diff Demo 2")).toBe(0);
  });

  it("refuses the same key from another person in the shop", async () => {
    const key = { "idempotency-key": "key-person-0001" };
    await call(addCustomer, "/api/v1/customers", {
      token: ownerToken,
      body: { name: "Person Demo" },
      headers: key,
    });
    const res = await call(addCustomer, "/api/v1/customers", {
      token: memberToken,
      body: { name: "Person Demo" },
      headers: key,
    });
    expect(res.status).toBe(409);
  });

  it("stores nothing when the call fails, so a retry runs again", async () => {
    const key = { "idempotency-key": "key-fail-0001" };
    const failed = await call(addCustomer, "/api/v1/customers", {
      token: ownerToken,
      body: { name: "Fail Demo", fail: true },
      headers: key,
    });
    expect(failed.status).toBe(422);
    // The insert the handler made was rolled back with it.
    expect(await customerCount("Fail Demo")).toBe(0);
    const stored = await db.query<{ n: number }>(
      "select count(*)::int as n from app.idempotency_keys where key = 'key-fail-0001'",
    );
    expect(stored.rows[0]!.n).toBe(0);
  });

  it("keeps keys per shop", async () => {
    const otherToken = await signIn(db, "othershop.demo@example.com");
    await call(shops, "/api/v1/shops", {
      token: otherToken,
      body: { shopName: "Spruce Demo Shop", yourName: "Other Demo", timeZone: "UTC" },
    });
    const key = { "idempotency-key": "key-shared-0001" };
    const a = await call(addCustomer, "/api/v1/customers", {
      token: ownerToken,
      body: { name: "Shared Key Demo" },
      headers: key,
    });
    const b = await call(addCustomer, "/api/v1/customers", {
      token: otherToken,
      body: { name: "Shared Key Demo" },
      headers: key,
    });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.headers.get("idempotent-replayed")).toBeNull();
    expect(await customerCount("Shared Key Demo")).toBe(2);
  });

  it("requires a key when the route says so, and checks its shape", async () => {
    const none = await call(mustHaveKey, "/api/v1/k", { token: ownerToken, body: {} });
    expect(none.status).toBe(400);
    expect((await none.json()).error.code).toBe("idempotency_key_needed");
    const bad = await call(mustHaveKey, "/api/v1/k", {
      token: ownerToken,
      body: {},
      headers: { "idempotency-key": "short" },
    });
    expect((await bad.json()).error.code).toBe("idempotency_key_invalid");
    const ok = await call(mustHaveKey, "/api/v1/k", {
      token: ownerToken,
      body: {},
      headers: { "idempotency-key": "a-good-key-123" },
    });
    expect(ok.status).toBe(201);
  });

  describe("old keys are removed, a few at a time, when a new key is stored", () => {
    const keyRows = async (like: string) =>
      (
        await db.query<{ key: string }>(
          "select key from app.idempotency_keys where key like $1 order by key",
          [like],
        )
      ).rows.map((r) => r.key);
    const add = (key: string) =>
      call(addCustomer, "/api/v1/customers", {
        token: ownerToken,
        body: { name: `Sweep ${key}` },
        headers: { "idempotency-key": key },
      });
    const backdate = (key: string, days: number) =>
      db.query(
        "update app.idempotency_keys set created_at = now() - ($2::int * interval '1 day') where key = $1",
        [key, days],
      );

    it("an old key goes, a fresh one stays and still answers a repeat", async () => {
      expect((await add("sweep-old-0001")).status).toBe(201);
      expect((await add("sweep-fresh-0001")).status).toBe(201);
      await backdate("sweep-old-0001", IDEMPOTENCY_KEEP_DAYS + 1);
      await backdate("sweep-fresh-0001", IDEMPOTENCY_KEEP_DAYS - 1);
      expect((await add("sweep-trigger-0001")).status).toBe(201);

      expect(await keyRows("sweep-%")).toEqual(["sweep-fresh-0001", "sweep-trigger-0001"]);
      const repeat = await add("sweep-fresh-0001");
      expect(repeat.status).toBe(201);
      expect(repeat.headers.get("idempotent-replayed")).toBe("true");
      // An old key repeated after it went simply runs again (the same as a new request).
      const again = await add("sweep-old-0001");
      expect(again.headers.get("idempotent-replayed")).toBeNull();
    });

    it("removes only a small batch each time", async () => {
      await db.query(
        `insert into app.idempotency_keys (org_id, key, request_fingerprint, response_status, response_body, created_at)
         select org_id, 'batch-' || g, repeat('a', 64), 201, '{}'::jsonb, now() - interval '30 days'
           from (select distinct org_id from app.customers where name like 'Sweep %' limit 1) o
          cross join generate_series(1, $1::int) g`,
        [IDEMPOTENCY_KEYS_PER_SWEEP + 5],
      );
      expect(await keyRows("batch-%")).toHaveLength(IDEMPOTENCY_KEYS_PER_SWEEP + 5);
      await add("sweep-batch-0001");
      expect(await keyRows("batch-%")).toHaveLength(5);
      await add("sweep-batch-0002");
      expect(await keyRows("batch-%")).toHaveLength(0);
    });
  });
});

describe("rate limits", () => {
  it("count signed-in calls per person and per shop, and sign-in calls per address", async () => {
    const keys: string[] = [];
    const spy: RateLimiter = {
      async hit(key: string, rule: Rule) {
        keys.push(`${key} ${rule.limit}/${rule.windowMs}`);
        return { allowed: true, retryAfterSeconds: 0 };
      },
    };
    setRateLimiterForTests(spy);
    try {
      await call(read, "/api/v1/r", { token: ownerToken });
      await call(echo, "/api/v1/x", {
        body: { name: "Kim" },
        headers: { "x-forwarded-for": "192.0.2.7" },
      });
    } finally {
      setRateLimiterForTests(undefined);
    }
    expect(keys[0]).toMatch(/^user:[0-9a-f-]{36} 120\/60000$/);
    expect(keys[1]).toMatch(/^shop:[0-9a-f-]{36} 300\/60000$/);
    expect(keys[2]).toBe("public:192.0.2.7 60/60000");
  });

  it("answer 429 with Retry-After when a limit is reached", async () => {
    setRateLimiterForTests({
      hit: async () => ({ allowed: false, retryAfterSeconds: 42 }),
    });
    try {
      const res = await call(read, "/api/v1/r", { token: ownerToken });
      expect(res.status).toBe(429);
      expect(res.headers.get("retry-after")).toBe("42");
      expect((await res.json()).error.code).toBe("too_many_requests");
    } finally {
      setRateLimiterForTests(undefined);
    }
  });

  it("use the address the nearest proxy added (the last one)", () => {
    const req = (xff?: string) =>
      new Request(APP_URL, { headers: xff ? { "x-forwarded-for": xff } : {} });
    expect(clientAddress(req("198.51.100.1"))).toBe("198.51.100.1");
    expect(clientAddress(req("10.0.0.1, 198.51.100.2"))).toBe("198.51.100.2");
    expect(clientAddress(req())).toBe("unknown");
  });
});

describe("a route that answers with a file", () => {
  const download = api.post({
    auth: "shop",
    body: z.object({}),
    handler: async ({ shop }) =>
      new FileReply("notes-2026-12-05.txt", "text/plain; charset=utf-8", `Hello ${shop.name}`),
  });
  const downloadKeyed = api.post({
    auth: "shop",
    idempotency: "optional",
    body: z.object({}),
    handler: async () => new FileReply("a.txt", "text/plain", "one file"),
  });

  it("saves it as an attachment, never cached, and keeps every check", async () => {
    const res = await call(download, "/api/v1/d", { token: ownerToken, body: {} });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="notes-2026-12-05.txt"',
    );
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("Hello Cedar Demo Shop");
    // The same checks as any route: signed in, same site, JSON in.
    expect((await call(download, "/api/v1/d", { body: {} })).status).toBe(401);
    expect(
      (await call(download, "/api/v1/d", { token: ownerToken, body: {}, bare: true })).status,
    ).toBe(403);
    expect(
      (
        await call(download, "/api/v1/d", {
          token: ownerToken,
          rawBody: "x",
          headers: { "content-type": "text/plain" },
        })
      ).status,
    ).toBe(415);
  });

  it("never stores a file as an idempotent answer", async () => {
    const headers = { "idempotency-key": "key-file-0001" };
    const first = await call(downloadKeyed, "/api/v1/d2", { token: ownerToken, body: {}, headers });
    expect(first.headers.get("content-disposition")).toContain("attachment");
    const stored = await db.query("select 1 from app.idempotency_keys where key = 'key-file-0001'");
    expect(stored.rowCount).toBe(0);
  });

  it("refuses a file name that could break the header", () => {
    expect(() => new FileReply('a"b.txt', "text/plain", "")).toThrow();
    expect(() => new FileReply("../a.txt", "text/plain", "")).toThrow();
    expect(() => new FileReply("a\r\nb.txt", "text/plain", "")).toThrow();
  });
});

describe("a route whose body is a file, and a route that answers with bytes", () => {
  const upload = api.post({
    auth: "shop",
    raw: { maxBytes: 10 },
    idempotency: "optional",
    handler: async ({ bytes }) => ({ size: bytes!.byteLength, first: bytes![0] ?? null }),
  });
  const show = api.get({
    auth: "shop",
    handler: async () => new BytesReply("receipt.png", "image/png", new Uint8Array([1, 2, 3])),
  });
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  it("hands over the bytes whatever the content type says, and keeps every other check", async () => {
    const res = await call(upload, "/api/v1/u", {
      token: ownerToken,
      bytes: png,
      headers: { "content-type": "image/png" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ size: 4, first: 0x89 });
    // The same checks as any route: signed in, same site, the size, the rate limits' shape.
    expect((await call(upload, "/api/v1/u", { bytes: png })).status).toBe(401);
    expect(
      (await call(upload, "/api/v1/u", { token: ownerToken, bytes: png, bare: true })).status,
    ).toBe(403);
    const big = await call(upload, "/api/v1/u", { token: ownerToken, bytes: new Uint8Array(11) });
    expect(big.status).toBe(413);
    expect((await big.json()).error.code).toBe("too_large");
  });

  it("treats the same key with other bytes as another request", async () => {
    const headers = { "idempotency-key": "key-raw-0001", "content-type": "image/png" };
    const a = await call(upload, "/api/v1/u", { token: ownerToken, bytes: png, headers });
    expect(a.status).toBe(200);
    const again = await call(upload, "/api/v1/u", { token: ownerToken, bytes: png, headers });
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    const other = await call(upload, "/api/v1/u", {
      token: ownerToken,
      bytes: new Uint8Array([9, 9]),
      headers,
    });
    expect(other.status).toBe(409);
  });

  it("answers with the bytes inline, never sniffed, never shared", async () => {
    const res = await call(show, "/api/v1/s", { token: ownerToken });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-disposition")).toBe('inline; filename="receipt.png"');
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1, 2, 3]);
    expect((await call(show, "/api/v1/s")).status).toBe(401);
  });

  it("refuses a file name that could break the header", () => {
    expect(() => new BytesReply('a"b.png', "image/png", new Uint8Array())).toThrow();
  });
});
