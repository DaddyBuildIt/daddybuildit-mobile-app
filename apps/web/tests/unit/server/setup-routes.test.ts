// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { ENGINE_VERSION } from "@benchbook/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as listCustomersRoute, POST as addCustomer } from "@/app/api/v1/customers/route";
import {
  DELETE as deleteCustomer,
  GET as getCustomer,
  PATCH as patchCustomer,
} from "@/app/api/v1/customers/[id]/route";
import { GET as listKinds, POST as addKind } from "@/app/api/v1/job-types/route";
import { PATCH as patchKind } from "@/app/api/v1/job-types/[id]/route";
import { GET as getRate, PUT as putRate } from "@/app/api/v1/shop-rate/route";
import { POST as shops } from "@/app/api/v1/shops/route";
import { call, signIn, startServer, stopServer } from "./harness";

let db: DbConnection;
let a: string; // shop A's token
let b: string; // shop B's token

beforeAll(async () => {
  db = await startServer();
  a = await signIn(db, "alder.setup@example.com");
  b = await signIn(db, "birch.setup@example.com");
  for (const [token, shopName] of [
    [a, "Alder Demo Shop"],
    [b, "Birch Demo Shop"],
  ] as const) {
    const res = await call(shops, "/api/v1/shops", {
      token,
      body: { shopName, yourName: "Demo Person", timeZone: "America/New_York" },
    });
    expect(res.status).toBe(201);
  }
});
afterAll(async () => {
  await stopServer(db);
});

const json = async (res: Response) => (await res.json()) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctxFor = (id: string) => ({ id });

const RATE = {
  overheadLines: [{ id: "overhead", name: "Overhead", monthlyCents: 110_000 }],
  payWantedYearCents: 5_500_000,
  weeksPerYear: 48,
  hoursPerWeek: 40,
  billablePercent: 50,
};

describe("shop rate", () => {
  it("says none is set yet", async () => {
    const res = await call(getRate, "/api/v1/shop-rate", { token: a });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ shopRate: null });
  });

  it("works the rate out on the server, stores it, and returns the working", async () => {
    const res = await call(putRate, "/api/v1/shop-rate", { method: "PUT", token: a, body: RATE });
    expect(res.status).toBe(200);
    const { shopRate } = await json(res);
    expect(shopRate.rateCents).toBe(7104);
    expect(shopRate.version).toBe(1);
    expect(shopRate.engineVersion).toBe(ENGINE_VERSION);
    expect(shopRate.breakdown).toMatchObject({
      overheadPerHourCents: 1375,
      payPerHourCents: 5729,
      billableHoursPerYear: 960,
      monthlyOverheadCents: 110_000,
    });
    expect(shopRate.working.map((s: { label: string }) => s.label)).toContain("Shop rate");
    expect(shopRate.inputs.helperWagesYearCents).toBe(0);
    expect(new Date(shopRate.savedAt).getTime()).not.toBeNaN();

    const again = await json(await call(getRate, "/api/v1/shop-rate", { token: a }));
    expect(again).toEqual({ shopRate });
  });

  it("ignores any rate the client sends", async () => {
    const res = await call(putRate, "/api/v1/shop-rate", {
      method: "PUT",
      token: a,
      body: { ...RATE, rateCents: 1, rate_cents: 1, version: 99, engineVersion: "9.9" },
    });
    expect(res.status).toBe(200);
    const { shopRate } = await json(res);
    expect(shopRate.rateCents).toBe(7104);
    expect(shopRate.engineVersion).toBe(ENGINE_VERSION);
    expect(shopRate.inputs).not.toHaveProperty("rateCents");
  });

  it("makes a new version on each save and keeps only one current", async () => {
    const before = await json(await call(getRate, "/api/v1/shop-rate", { token: a }));
    const res = await call(putRate, "/api/v1/shop-rate", {
      method: "PUT",
      token: a,
      body: { ...RATE, helperWagesYearCents: 2_000_000 },
    });
    const { shopRate } = await json(res);
    expect(shopRate.version).toBe(before.shopRate.version + 1);
    expect(shopRate.rateCents).toBeGreaterThan(7104);
    const rows = await db.query<{ version: number; is_current: boolean; rate_cents: number }>(
      `select r.version, r.is_current, r.rate_cents from app.rate_settings r
         join app.organizations o on o.id = r.org_id where o.name = 'Alder Demo Shop' order by version`,
    );
    expect(rows.rows.filter((r) => r.is_current)).toHaveLength(1);
    expect(rows.rows.at(-1)!.is_current).toBe(true);
    expect(rows.rows.length).toBeGreaterThanOrEqual(3);
  });

  const bad = async (patch: Record<string, unknown>) => {
    const res = await call(putRate, "/api/v1/shop-rate", {
      method: "PUT",
      token: a,
      body: { ...RATE, ...patch },
    });
    expect(res.status).toBe(400);
    return (await json(res)).error as { message: string; fields: Record<string, string> };
  };

  it("says what is wrong next to the right field", async () => {
    expect((await bad({ payWantedYearCents: 55.5 })).fields.payWantedYearCents).toBe(
      "Pay you want must be whole cents.",
    );
    expect((await bad({ payWantedYearCents: -1 })).fields.payWantedYearCents).toBe(
      "Pay you want cannot be below zero.",
    );
    expect((await bad({ payWantedYearCents: "55000" })).fields.payWantedYearCents).toBe(
      "Pay you want must be a number.",
    );
    expect((await bad({ payWantedYearCents: 2_000_000_000 })).fields.payWantedYearCents).toContain(
      "is more than $10,000,000 a year",
    );
    expect((await bad({ helperWagesYearCents: -5 })).fields.helperWagesYearCents).toBe(
      "Helper wages cannot be below zero.",
    );
    expect(
      (await bad({ overheadLines: [{ id: "x", name: "Rent", monthlyCents: -1 }] })).fields[
        "overheadLines.0.monthlyCents"
      ],
    ).toBe("Monthly overhead cannot be below zero.");
    expect((await bad({ weeksPerYear: 53 })).fields.weeksPerYear).toBe(
      "Weeks a year can be at most 52 weeks.",
    );
    expect((await bad({ hoursPerWeek: 169 })).fields.hoursPerWeek).toContain("at most 168");
    expect((await bad({ billablePercent: 101 })).fields.billablePercent).toContain("at most 100");
    expect((await bad({ billablePercent: 33.333 })).fields.billablePercent).toBe(
      "Percent of hours you can bill can have at most 2 decimal places.",
    );
    expect((await bad({ hoursPerWeek: 0.1 + 0.2 })).fields.hoursPerWeek).toContain(
      "decimal places",
    );
    expect((await bad({ weeksPerYear: undefined })).fields.weeksPerYear).toContain(
      "must be a number",
    );
  });

  it("turns an engine refusal into a 400 next to the right field", async () => {
    const zero = await bad({ weeksPerYear: 0 });
    expect(zero.message).toContain("billable hours");
    expect(zero.fields.billablePercent).toBe(zero.message);
    const dupes = await bad({
      overheadLines: [
        { id: "rent", name: "Rent", monthlyCents: 100 },
        { id: "rent", name: "Power", monthlyCents: 100 },
      ],
    });
    expect(dupes.fields["overheadLines.1.id"]).toContain("same id");
  });

  it("needs a signed-in person with a shop", async () => {
    expect((await call(getRate, "/api/v1/shop-rate")).status).toBe(401);
    const newcomer = await signIn(db, "newcomer.setup@example.com");
    expect((await call(getRate, "/api/v1/shop-rate", { token: newcomer })).status).toBe(409);
  });

  it("keeps one shop's rate from another's", async () => {
    expect(await json(await call(getRate, "/api/v1/shop-rate", { token: b }))).toEqual({
      shopRate: null,
    });
    const res = await call(putRate, "/api/v1/shop-rate", {
      method: "PUT",
      token: b,
      body: { ...RATE, payWantedYearCents: 1_000_000 },
    });
    expect((await json(res)).shopRate.version).toBe(1);
    const mine = await json(await call(getRate, "/api/v1/shop-rate", { token: a }));
    expect(mine.shopRate.inputs.payWantedYearCents).toBe(5_500_000);
  });

  it("saves once for a repeated Idempotency-Key", async () => {
    const count = async () =>
      (await db.query<{ n: number }>("select count(*)::int as n from app.rate_settings")).rows[0]!
        .n;
    const headers = { "idempotency-key": "rate-save-0001" };
    const body = { ...RATE, payWantedYearCents: 4_000_000 };
    const first = await call(putRate, "/api/v1/shop-rate", {
      method: "PUT",
      token: a,
      body,
      headers,
    });
    const n = await count();
    const second = await call(putRate, "/api/v1/shop-rate", {
      method: "PUT",
      token: a,
      body,
      headers,
    });
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    expect(await json(second)).toEqual(await json(first));
    expect(await count()).toBe(n);
  });
});

describe("kinds of job", () => {
  const make = async (token: string, name: string, stages: string[], headers = {}) =>
    call(addKind, "/api/v1/job-types", { token, body: { name, stages }, headers });

  it("adds a kind with its stages in order and lists it", async () => {
    const res = await make(a, "  Dining table ", [" Design ", "Milling", "Finish"]);
    expect(res.status).toBe(201);
    const { jobType } = await json(res);
    expect(jobType).toMatchObject({
      name: "Dining table",
      stages: ["Design", "Milling", "Finish"],
      stageMultipliers: {},
      archived: false,
      archivedAt: null,
    });
    const list = await json(await call(listKinds, "/api/v1/job-types", { token: a }));
    expect(list.jobTypes.map((k: { name: string }) => k.name)).toContain("Dining table");
  });

  it("changes the name and the stages (add, remove, reorder)", async () => {
    const { jobType } = await json(await make(a, "Bookshelf", ["Design", "Milling", "Finish"]));
    const res = await call(patchKind, `/api/v1/job-types/${jobType.id}`, {
      method: "PATCH",
      token: a,
      params: ctxFor(jobType.id),
      body: { name: "Tall bookshelf", stages: ["Finish", "Design", "Install"] },
    });
    expect(res.status).toBe(200);
    expect((await json(res)).jobType).toMatchObject({
      name: "Tall bookshelf",
      stages: ["Finish", "Design", "Install"],
    });
  });

  it("archives and brings back, and lists archived only on request", async () => {
    const { jobType } = await json(await make(a, "Stool", ["Milling"]));
    const patch = (archived: boolean) =>
      call(patchKind, `/api/v1/job-types/${jobType.id}`, {
        method: "PATCH",
        token: a,
        params: ctxFor(jobType.id),
        body: { archived },
      });
    const archived = (await json(await patch(true))).jobType;
    expect(archived.archived).toBe(true);
    expect(archived.archivedAt).not.toBeNull();
    const names = async (q: string) =>
      (await json(await call(listKinds, `/api/v1/job-types${q}`, { token: a }))).jobTypes.map(
        (k: { name: string }) => k.name,
      );
    expect(await names("")).not.toContain("Stool");
    expect(await names("?archived=1")).toContain("Stool");
    // Archived ones come last.
    const all = await names("?archived=1");
    expect(all.at(-1)).toBe("Stool");
    // Archiving again keeps the first time.
    expect((await json(await patch(true))).jobType.archivedAt).toBe(archived.archivedAt);
    const back = (await json(await patch(false))).jobType;
    expect(back.archived).toBe(false);
    expect(await names("")).toContain("Stool");
  });

  it("never changes stage_multipliers", async () => {
    const { jobType } = await json(await make(a, "Desk", ["Milling", "Finish"]));
    await db.query(
      `update app.job_types set stage_multipliers = '{"Finish": 1.25}' where id = $1`,
      [jobType.id],
    );
    const res = await call(patchKind, `/api/v1/job-types/${jobType.id}`, {
      method: "PATCH",
      token: a,
      params: ctxFor(jobType.id),
      body: { name: "Big desk", stageMultipliers: { Finish: 9 }, stage_multipliers: {} },
    });
    expect(res.status).toBe(200);
    expect((await json(res)).jobType.stageMultipliers).toEqual({ Finish: 1.25 });
  });

  const stageMessage = async (stages: unknown, path: string) => {
    const res = await call(addKind, "/api/v1/job-types", {
      token: a,
      body: { name: "Check", stages },
    });
    expect(res.status).toBe(400);
    return (await json(res)).error.fields[path] as string;
  };

  it("refuses bad stage keys with a plain message next to the stage", async () => {
    expect(await stageMessage(["Design", "  "], "stages.1")).toBe("Give this stage a name.");
    expect(await stageMessage(["Design", "design"], "stages.1")).toContain("already have a stage");
    expect(await stageMessage(["Design", " DESIGN "], "stages.1")).toContain(
      "already have a stage",
    );
    expect(await stageMessage(["2"], "stages.0")).toContain("cannot be only a number");
    expect(await stageMessage(["x".repeat(41)], "stages.0")).toContain("40 characters");
    expect(
      await stageMessage(
        Array.from({ length: 31 }, (_, i) => `Stage ${i}`),
        "stages",
      ),
    ).toContain("at most 30");
    expect(await stageMessage([5], "stages.0")).toBe("Each stage needs a name.");
    // 40 characters and 30 stages are fine.
    expect(
      (
        await make(
          a,
          "Edge",
          Array.from({ length: 30 }, (_, i) => `S${i + 1}x`),
        )
      ).status,
    ).toBe(201);
    expect((await make(a, "Edge 2", ["y".repeat(40)])).status).toBe(201);
  });

  it("refuses a missing or empty name, and an empty patch", async () => {
    const empty = await call(addKind, "/api/v1/job-types", {
      token: a,
      body: { name: "   ", stages: [] },
    });
    expect(empty.status).toBe(400);
    expect((await json(empty)).error.fields.name).toBe("Give this kind of job a name.");
    const { jobType } = await json(await make(a, "Plain", ["Milling"]));
    const nothing = await call(patchKind, `/api/v1/job-types/${jobType.id}`, {
      method: "PATCH",
      token: a,
      params: ctxFor(jobType.id),
      body: {},
    });
    expect(nothing.status).toBe(400);
  });

  it("keeps one shop's kinds from another's (404)", async () => {
    const { jobType } = await json(await make(b, "Birch only", ["Milling"]));
    const names = (
      await json(await call(listKinds, "/api/v1/job-types?archived=1", { token: a }))
    ).jobTypes.map((k: { name: string }) => k.name);
    expect(names).not.toContain("Birch only");
    for (const id of [jobType.id, "11111111-1111-4111-8111-111111111111", "not-an-id"]) {
      const res = await call(patchKind, `/api/v1/job-types/${id}`, {
        method: "PATCH",
        token: a,
        params: ctxFor(id),
        body: { archived: true },
      });
      expect(res.status).toBe(404);
      expect((await json(res)).error.code).toBe("not_found");
    }
    const row = await db.query<{ archived_at: Date | null; name: string }>(
      "select archived_at, name from app.job_types where id = $1",
      [jobType.id],
    );
    expect(row.rows[0]!.archived_at).toBeNull();
  });

  it("creates once for a repeated Idempotency-Key", async () => {
    const headers = { "idempotency-key": "kind-create-0001" };
    const first = await make(a, "Once only", ["Milling"], headers);
    const second = await make(a, "Once only", ["Milling"], headers);
    expect(second.status).toBe(201);
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    expect((await json(second)).jobType.id).toBe((await json(first)).jobType.id);
    const n = await db.query<{ n: number }>(
      "select count(*)::int as n from app.job_types where name = 'Once only'",
    );
    expect(n.rows[0]!.n).toBe(1);
    expect((await make(a, "Different", ["Milling"], headers)).status).toBe(409);
  });
});

describe("customers", () => {
  const add = (token: string, body: unknown, headers = {}) =>
    call(addCustomer, "/api/v1/customers", { token, body, headers });
  const names = async (token: string, qs = "") =>
    (await json(await call(listCustomersRoute, `/api/v1/customers${qs}`, { token }))).customers.map(
      (c: { name: string }) => c.name,
    );

  it("adds, reads, changes and clears a customer", async () => {
    const res = await add(a, {
      name: " Maple Street Dental ",
      email: "front.desk@example.com",
      phone: "555-0100",
      note: "Likes oak",
    });
    expect(res.status).toBe(201);
    const { customer } = await json(res);
    expect(customer).toMatchObject({
      name: "Maple Street Dental",
      email: "front.desk@example.com",
      phone: "555-0100",
      note: "Likes oak",
    });
    const got = await json(
      await call(getCustomer, `/api/v1/customers/${customer.id}`, {
        token: a,
        params: ctxFor(customer.id),
      }),
    );
    expect(got.customer).toEqual(customer);
    const patched = await json(
      await call(patchCustomer, `/api/v1/customers/${customer.id}`, {
        method: "PATCH",
        token: a,
        params: ctxFor(customer.id),
        body: { name: "Maple Dental", email: "", note: null },
      }),
    );
    expect(patched.customer).toMatchObject({
      name: "Maple Dental",
      email: null,
      note: null,
      phone: "555-0100",
    });
  });

  it("needs a name and checks email and lengths", async () => {
    const noName = await add(a, { email: "x@example.com" });
    expect(noName.status).toBe(400);
    expect((await json(noName)).error.fields.name).toBe("Type the customer's name.");
    expect((await json(await add(a, { name: "  " }))).error.fields.name).toBe(
      "Type the customer's name.",
    );
    expect((await json(await add(a, { name: "Ok", email: "nope" }))).error.fields.email).toBe(
      "That does not look like an email address.",
    );
    expect(
      (await json(await add(a, { name: "Ok", note: "n".repeat(2001) }))).error.fields.note,
    ).toContain("at most 2000");
    expect(
      (await json(await add(a, { name: "Ok", phone: "1".repeat(41) }))).error.fields.phone,
    ).toContain("at most 40");
    expect((await json(await add(a, { name: "n".repeat(121) }))).error.fields.name).toContain(
      "at most 120",
    );
    expect((await add(a, { name: "Just a name" })).status).toBe(201);
  });

  it("finds customers by name, any case, and limits the list", async () => {
    for (const name of [
      "Cedar Hollow Farm",
      "Ash Grove School",
      "cedar lane bakery",
      "100% Pine_Co",
    ]) {
      await add(a, { name });
    }
    expect(await names(a, "?q=CEDAR")).toEqual(["Cedar Hollow Farm", "cedar lane bakery"]);
    expect(await names(a, "?q=%25")).toEqual(["100% Pine_Co"]);
    expect(await names(a, "?q=_")).toEqual(["100% Pine_Co"]);
    expect(await names(a, "?q=zzz")).toEqual([]);
    expect((await names(a, "?limit=2")).length).toBe(2);
    expect((await call(listCustomersRoute, "/api/v1/customers?limit=0", { token: a })).status).toBe(
      400,
    );
    expect(
      (await call(listCustomersRoute, "/api/v1/customers?limit=101", { token: a })).status,
    ).toBe(400);
  });

  it("deletes a customer, but refuses one who has quotes", async () => {
    const { customer: gone } = await json(await add(a, { name: "Delete me" }));
    const del = (id: string, token = a) =>
      call(deleteCustomer, `/api/v1/customers/${id}`, {
        method: "DELETE",
        token,
        params: ctxFor(id),
      });
    const ok = await del(gone.id);
    expect(ok.status).toBe(200);
    expect(await json(ok)).toEqual({ deleted: true });
    expect((await del(gone.id)).status).toBe(404);

    const { customer: kept } = await json(await add(a, { name: "Has a quote" }));
    await db.query(
      `insert into app.quotes (org_id, customer_id, title)
       select org_id, id, 'Walnut bookcase' from app.customers where id = $1`,
      [kept.id],
    );
    const refused = await del(kept.id);
    expect(refused.status).toBe(409);
    const body = await json(refused);
    expect(body.error.code).toBe("customer_has_quotes");
    expect(body.error.message).toContain("has quotes");
    expect(await names(a, "?q=Has a quote")).toEqual(["Has a quote"]);
    const quote = await db.query<{ customer_id: string | null }>(
      "select customer_id from app.quotes where title = 'Walnut bookcase'",
    );
    expect(quote.rows[0]!.customer_id).toBe(kept.id);
  });

  it("keeps one shop's customers from another's (404)", async () => {
    const { customer } = await json(await add(b, { name: "Birch Customer" }));
    expect(await names(a, "?q=Birch")).toEqual([]);
    const probes = [
      call(getCustomer, `/api/v1/customers/${customer.id}`, {
        token: a,
        params: ctxFor(customer.id),
      }),
      call(patchCustomer, `/api/v1/customers/${customer.id}`, {
        method: "PATCH",
        token: a,
        params: ctxFor(customer.id),
        body: { name: "Hijacked" },
      }),
      call(deleteCustomer, `/api/v1/customers/${customer.id}`, {
        method: "DELETE",
        token: a,
        params: ctxFor(customer.id),
      }),
      call(getCustomer, "/api/v1/customers/not-an-id", { token: a, params: ctxFor("not-an-id") }),
    ];
    for (const res of await Promise.all(probes)) {
      expect(res.status).toBe(404);
      expect((await json(res)).error.code).toBe("not_found");
    }
    expect(await names(b, "?q=Birch")).toEqual(["Birch Customer"]);
  });

  it("creates once for a repeated Idempotency-Key", async () => {
    const headers = { "idempotency-key": "customer-create-0001" };
    const first = await add(a, { name: "Only once" }, headers);
    const second = await add(a, { name: "Only once" }, headers);
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    expect((await json(second)).customer.id).toBe((await json(first)).customer.id);
    expect(await names(a, "?q=Only once")).toEqual(["Only once"]);
  });
});

describe("events", () => {
  const events = async () =>
    (
      await db.query<{ name: string; props: Record<string, unknown>; org_id: string }>(
        `select e.name, e.props, e.org_id from app.events e
           join app.organizations o on o.id = e.org_id
          where o.name = 'Alder Demo Shop' order by e.occurred_at, e.id`,
      )
    ).rows;

  it("records the four events, with no personal data", async () => {
    const all = await events();
    const seen = new Set(all.map((e) => e.name));
    for (const name of [
      "shop_rate_saved",
      "job_type_created",
      "job_type_archived",
      "customer_created",
    ]) {
      expect(seen, name).toContain(name);
    }
    const text = JSON.stringify(all);
    for (const secret of [
      "Maple",
      "example.com",
      "555-0100",
      "Likes oak",
      "Dining table",
      "Cedar",
      "Design",
    ]) {
      expect(text).not.toContain(secret);
    }
    const rate = all.find((e) => e.name === "shop_rate_saved")!;
    expect(rate.props).toMatchObject({
      version: 1,
      rate_cents: 7104,
      engine_version: ENGINE_VERSION,
    });
    expect(all.find((e) => e.name === "job_type_created")!.props).toHaveProperty("stage_count");
    expect(all.find((e) => e.name === "customer_created")!.props).toEqual({
      has_email: true,
      has_phone: true,
    });
  });

  it("records an archive once, not on a repeat or a bring back", async () => {
    const before = (await events()).filter((e) => e.name === "job_type_archived").length;
    const { jobType } = await json(
      await call(addKind, "/api/v1/job-types", {
        token: a,
        body: { name: "Event kind", stages: ["Milling"] },
      }),
    );
    const patch = (archived: boolean) =>
      call(patchKind, `/api/v1/job-types/${jobType.id}`, {
        method: "PATCH",
        token: a,
        params: ctxFor(jobType.id),
        body: { archived },
      });
    await patch(true);
    await patch(true);
    await patch(false);
    const after = (await events()).filter((e) => e.name === "job_type_archived").length;
    expect(after - before).toBe(1);
  });

  it("writes no event when the change fails", async () => {
    const before = (await events()).length;
    await call(addCustomer, "/api/v1/customers", { token: a, body: { name: "" } });
    await call(addKind, "/api/v1/job-types", { token: a, body: { name: "x", stages: ["1"] } });
    expect((await events()).length).toBe(before);
  });
});
