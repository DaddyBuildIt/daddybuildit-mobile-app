// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import {
  ENGINE_VERSION,
  canonicalizeQuote,
  computeQuote,
  type QuoteInput,
} from "@benchbook/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as addCustomer } from "@/app/api/v1/customers/route";
import { POST as addKind } from "@/app/api/v1/job-types/route";
import { GET as listQuotes, POST as addQuote } from "@/app/api/v1/quotes/route";
import { DELETE as deleteQuote, GET as getQuote } from "@/app/api/v1/quotes/[id]/route";
import { PUT as putDraft } from "@/app/api/v1/quotes/[id]/draft/route";
import { GET as getCopy } from "@/app/api/v1/quotes/[id]/customer-copy/route";
import { PUT as putRate } from "@/app/api/v1/shop-rate/route";
import { POST as shops } from "@/app/api/v1/shops/route";
import { EVENT_NAMES } from "@/server/events";
import { customerCopy } from "@/server/quotes/customer-copy";
import { quoteFingerprint } from "@/server/quotes/fingerprint";
import { call, signIn, startServer, stopServer } from "./harness";

let db: DbConnection;
let a: string;
let b: string;
let c: string; // a shop with no shop rate

beforeAll(async () => {
  db = await startServer();
  a = await signIn(db, "alder.quotes@example.com");
  b = await signIn(db, "birch.quotes@example.com");
  c = await signIn(db, "cedar.quotes@example.com");
  for (const [token, shopName] of [
    [a, "Alder Demo Shop"],
    [b, "Birch Demo Shop"],
    [c, "Cedar Demo Shop"],
  ] as const) {
    const res = await call(shops, "/api/v1/shops", {
      token,
      body: { shopName, yourName: "Demo Person", timeZone: "America/New_York" },
    });
    expect(res.status).toBe(201);
  }
  for (const token of [a, b]) await setRate(token, 5_500_000);
});
afterAll(async () => {
  await stopServer(db);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as any;
const ctx = (id: string) => ({ id });

/** $71.04 an hour with the default pay; a bigger pay makes a different rate. */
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
  return (await json(res)).shopRate.rateCents as number;
}

async function makeQuote(token: string, body: Record<string, unknown> = { title: "Walnut table" }) {
  const res = await call(addQuote, "/api/v1/quotes", { token, body });
  expect(res.status).toBe(201);
  return (await json(res)).quote;
}

/** The worked example: $132.00 walnut, 3 h 30 min labour, $50 delivery, 30% margin = $615.20. */
const worked = (patch: Record<string, unknown> = {}) => ({
  title: "Walnut table",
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

const put = (token: string, id: string, body: unknown, headers = {}) =>
  call(putDraft, `/api/v1/quotes/${id}/draft`, {
    method: "PUT",
    token,
    params: ctx(id),
    body,
    headers,
  });
const get = (token: string, id: string) =>
  call(getQuote, `/api/v1/quotes/${id}`, { token, params: ctx(id) });

describe("starting a quote", () => {
  it("needs a shop rate, and says so in plain words", async () => {
    const res = await call(addQuote, "/api/v1/quotes", {
      token: c,
      body: { title: "No rate yet" },
    });
    expect(res.status).toBe(409);
    const { error } = await json(res);
    expect(error.code).toBe("no_shop_rate");
    expect(error.message).toContain("shop rate");
    expect((await db.query("select 1 from app.quotes where title = 'No rate yet'")).rowCount).toBe(
      0,
    );
  });

  it("makes version 1 as a draft, priced by the engine at the shop's rate", async () => {
    const kind = (
      await json(
        await call(addKind, "/api/v1/job-types", {
          token: a,
          body: { name: "Dining table", stages: ["Design", "Milling", "Finish"] },
        }),
      )
    ).jobType;
    await db.query(
      "update app.organizations set default_margin_percent = 35.5, default_deposit_percent = 25 where name = 'Alder Demo Shop'",
    );
    const quote = await makeQuote(a, { title: "  Oak table  ", jobTypeId: kind.id });
    await db.query(
      "update app.organizations set default_margin_percent = 30, default_deposit_percent = 0 where name = 'Alder Demo Shop'",
    );
    expect(quote).toMatchObject({ title: "Oak table", status: "draft", customer: null });
    expect(quote.jobType).toMatchObject({ id: kind.id, stages: ["Design", "Milling", "Finish"] });
    expect(quote.shopRateCents).toBe(7104);
    expect(quote.version).toMatchObject({ versionNo: 1, isDraft: true, sentAt: null });
    expect(quote.version.engineVersion).toBe(ENGINE_VERSION);
    expect(quote.earlierVersions).toEqual([]);
    expect(quote.version.input).toMatchObject({
      shopRateCents: 7104,
      marginPercent: 35.5,
      depositPercent: 25,
      finalRounding: "none",
      materials: [],
      extras: [],
    });
    expect(
      quote.version.input.labour.map((l: { stage: string; minutes: number }) => [
        l.stage,
        l.minutes,
      ]),
    ).toEqual([
      ["Design", 0],
      ["Milling", 0],
      ["Finish", 0],
    ]);
    // The stored result is the engine's own.
    expect(quote.version.result).toEqual(computeQuote(quote.version.input));
    expect(quote.version.result.priceCents).toBe(0);
    expect(quote.version.customerLines).toEqual([]);
  });

  it("is made once for a repeated Idempotency-Key", async () => {
    const headers = { "idempotency-key": "quote-start-0001" };
    const body = { title: "Once only" };
    const first = await call(addQuote, "/api/v1/quotes", { token: a, body, headers });
    const second = await call(addQuote, "/api/v1/quotes", { token: a, body, headers });
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    expect(await json(second)).toEqual(await json(first));
    expect((await db.query("select 1 from app.quotes where title = 'Once only'")).rowCount).toBe(1);
  });

  it("needs a title", async () => {
    const res = await call(addQuote, "/api/v1/quotes", { token: a, body: { title: "  " } });
    expect(res.status).toBe(400);
    expect((await json(res)).error.fields.title).toBe("The title is needed.");
  });
});

describe("saving a draft", () => {
  it("stores the input, result, totals, lines, customer lines, fingerprint and engine version", async () => {
    const quote = await makeQuote(a);
    const res = await put(a, quote.id, worked());
    expect(res.status).toBe(200);
    const saved = (await json(res)).quote;
    expect(saved.version.result.costCents).toBe(43064);
    expect(saved.version.result.priceCents).toBe(61520);
    expect(saved.version.result.depositCents).toBe(30760);
    expect(saved.version.input.shopRateCents).toBe(7104);
    expect(saved.version.versionNo).toBe(1);

    const row = (
      await db.query<Record<string, unknown>>(
        "select * from app.quote_versions where quote_id = $1",
        [quote.id],
      )
    ).rows;
    expect(row).toHaveLength(1);
    const v = row[0]!;
    expect(v).toMatchObject({
      materials_cents: 13200,
      labour_cents: 24864,
      extras_cents: 5000,
      cost_cents: 43064,
      price_cents: 61520,
      deposit_cents: 30760,
      engine_version: ENGINE_VERSION,
      sent_at: null,
    });
    expect(v.engine_input).toEqual(saved.version.input);
    expect(v.engine_result).toEqual(computeQuote(saved.version.input as QuoteInput));
    expect(v.customer_lines).toEqual([
      { description: "A walnut dining table", quantity: 1, unit: "table" },
    ]);
    expect(v.fingerprint).toBe(
      quoteFingerprint({
        input: saved.version.input,
        title: "Walnut table",
        customerLines: [{ description: "A walnut dining table", quantity: 1, unit: "table" }],
        priceCents: 61520,
        depositCents: 30760,
      }),
    );

    const lines = (
      await db.query<{
        position: number;
        kind: string;
        name: string;
        total_cents: number;
        minutes: number | null;
      }>(
        `select position, kind, name, total_cents, minutes from app.quote_lines
          where quote_version_id = $1 order by position`,
        [v.id],
      )
    ).rows;
    expect(lines.map((l) => [l.position, l.kind, l.name, l.total_cents])).toEqual([
      [0, "material", "Walnut", 13200],
      [1, "labour", "Design", 7104],
      [2, "labour", "Milling", 17760],
      [3, "extra", "Delivery", 5000],
    ]);
    expect(lines[2]!.minutes).toBe(150);
  });

  it("replaces the lines on every save, never adding to them", async () => {
    const quote = await makeQuote(a);
    await put(a, quote.id, worked());
    const second = worked({
      extras: [],
      expectedPriceCents: computeQuote({
        ...(worked() as unknown as QuoteInput),
        shopRateCents: 7104,
        extras: [],
      } as QuoteInput).priceCents,
    });
    expect((await put(a, quote.id, second)).status).toBe(200);
    const n = await db.query(
      `select 1 from app.quote_lines l join app.quote_versions v on v.id = l.quote_version_id
        where v.quote_id = $1`,
      [quote.id],
    );
    expect(n.rowCount).toBe(3);
    expect(
      (await db.query("select 1 from app.quote_versions where quote_id = $1", [quote.id])).rowCount,
    ).toBe(1);
  });

  it("changes the title, customer and kind of job on the quote itself", async () => {
    const customer = (
      await json(
        await call(addCustomer, "/api/v1/customers", {
          token: a,
          body: { name: "Maple Street Dental" },
        }),
      )
    ).customer;
    const quote = await makeQuote(a);
    const res = await put(a, quote.id, worked({ title: "Renamed", customerId: customer.id }));
    const saved = (await json(res)).quote;
    expect(saved).toMatchObject({
      title: "Renamed",
      customer: { id: customer.id, name: "Maple Street Dental" },
    });
    const list = (await json(await call(listQuotes, "/api/v1/quotes", { token: a }))).quotes;
    expect(list.find((q: { id: string }) => q.id === quote.id)).toMatchObject({
      title: "Renamed",
      customerName: "Maple Street Dental",
      priceCents: 61520,
      depositCents: 30760,
      versionNo: 1,
      status: "draft",
    });
  });

  it("saves nothing and answers 409 with the server's numbers when the expected price is wrong", async () => {
    const quote = await makeQuote(a);
    await put(a, quote.id, worked());
    const before = await db.query("select * from app.quote_versions where quote_id = $1", [
      quote.id,
    ]);
    const res = await put(a, quote.id, worked({ marginPercent: 40, expectedPriceCents: 61520 }));
    expect(res.status).toBe(409);
    const body = await json(res);
    expect(body.error.code).toBe("price_changed");
    expect(body.error.message).toMatch(/price changed/);
    // Cost $430.64 at 40% margin: $717.73.
    expect(body.current).toEqual({
      shopRateCents: 7104,
      priceCents: 71773,
      depositCents: 35887,
      costCents: 43064,
      profitCents: 28709,
    });
    const after = await db.query("select * from app.quote_versions where quote_id = $1", [
      quote.id,
    ]);
    expect(after.rows).toEqual(before.rows);
  });

  it("never takes a shop rate from the client", async () => {
    const quote = await makeQuote(a);
    const res = await put(
      a,
      quote.id,
      worked({
        shopRateCents: 1,
        rateCents: 1,
        priceCents: 5,
        fingerprint: "x".repeat(64),
        version: 9,
      }),
    );
    expect(res.status).toBe(200);
    const saved = (await json(res)).quote;
    expect(saved.version.input.shopRateCents).toBe(7104);
    expect(saved.version.result.priceCents).toBe(61520);
    expect(saved.version.versionNo).toBe(1);
  });

  it("prices at the shop's current rate: a changed rate changes the server's price", async () => {
    const token = await signIn(db, "willow.quotes@example.com");
    await call(shops, "/api/v1/shops", {
      token,
      body: { shopName: "Willow Demo Shop", yourName: "Demo Person", timeZone: "America/New_York" },
    });
    await setRate(token, 5_500_000);
    const quote = await makeQuote(token);
    expect((await put(token, quote.id, worked())).status).toBe(200);

    const newRate = await setRate(token, 8_000_000);
    expect(newRate).toBeGreaterThan(7104);
    // The screen still thinks $615.20: refused, and told the new numbers.
    const stale = await put(token, quote.id, worked());
    expect(stale.status).toBe(409);
    const { current } = await json(stale);
    expect(current.shopRateCents).toBe(newRate);
    expect(current.priceCents).toBeGreaterThan(61520);
    // With the new price it saves, and the stored input carries the new rate.
    const ok = await put(token, quote.id, worked({ expectedPriceCents: current.priceCents }));
    expect(ok.status).toBe(200);
    const saved = (await json(ok)).quote;
    expect(saved.version.input.shopRateCents).toBe(newRate);
    expect(saved.version.result.priceCents).toBe(current.priceCents);
    expect(saved.shopRateCents).toBe(newRate);
  });

  describe("says what is wrong in plain words", () => {
    const bad = async (patch: Record<string, unknown>) => {
      const quote = await makeQuote(a);
      const res = await put(a, quote.id, worked(patch));
      expect(res.status).toBe(400);
      return (await json(res)).error as { message: string; fields: Record<string, string> };
    };
    const line = {
      id: "m1",
      name: "Walnut",
      quantity: 10,
      unit: "board_foot",
      unitCostCents: 1200,
      wastePercent: 10,
    };

    it("title, margin, deposit and rounding", async () => {
      expect((await bad({ title: "" })).fields.title).toBe("The title is needed.");
      expect((await bad({ marginPercent: -1 })).fields.marginPercent).toBe(
        "The margin cannot be below zero.",
      );
      expect((await bad({ marginPercent: 100 })).fields.marginPercent).toBe(
        "The margin must be under 100%.",
      );
      expect((await bad({ marginPercent: 30.123 })).fields.marginPercent).toBe(
        "The margin can have at most 2 decimal places.",
      );
      expect((await bad({ depositPercent: 101 })).fields.depositPercent).toContain("at most 100");
      expect((await bad({ depositPercent: undefined })).fields.depositPercent).toBe(
        "The deposit must be a number.",
      );
      expect((await bad({ finalRounding: "ten" })).fields.finalRounding).toContain(
        "Pick how to round",
      );
      expect((await bad({ expectedPriceCents: 12.5 })).fields.expectedPriceCents).toBe(
        "The price must be whole cents.",
      );
      expect((await bad({ customerId: "not-an-id" })).fields.customerId).toBe(
        "Pick a customer from the list, or none.",
      );
    });

    it("materials", async () => {
      const f = async (m: Record<string, unknown>) =>
        (await bad({ materials: [{ ...line, ...m }] })).fields;
      expect((await f({ name: " " }))["materials.0.name"]).toBe("The material name is needed.");
      expect((await f({ quantity: -2 }))["materials.0.quantity"]).toBe(
        "The quantity cannot be below zero.",
      );
      expect((await f({ quantity: 1.2345 }))["materials.0.quantity"]).toBe(
        "The quantity can have at most 3 decimal places.",
      );
      expect((await f({ unit: "cubit" }))["materials.0.unit"]).toBe("Pick a unit from the list.");
      expect((await f({ unitCostCents: 12.5 }))["materials.0.unitCostCents"]).toBe(
        "The cost of one unit must be whole cents.",
      );
      expect((await f({ wastePercent: 1000.5 }))["materials.0.wastePercent"]).toContain(
        "at most 1,000 percent",
      );
    });

    it("takes the most waste the pricing engine allows, 1000 percent, and stores it", async () => {
      const quote = await makeQuote(a);
      const materials = [{ ...line, wastePercent: 1000 }];
      // The screen's price is for 10% waste: refused, and told the new price.
      const stale = await put(a, quote.id, worked({ materials }));
      expect(stale.status).toBe(409);
      const { current } = await json(stale);
      const ok = await put(
        a,
        quote.id,
        worked({ materials, expectedPriceCents: current.priceCents }),
      );
      expect(ok.status).toBe(200);
      const stored = await db.query<{ waste_percent: string }>(
        `select l.waste_percent from app.quote_lines l
           join app.quote_versions v on v.id = l.quote_version_id
          where v.quote_id = $1 and l.kind = 'material'`,
        [quote.id],
      );
      expect(stored.rows.map((r) => Number(r.waste_percent))).toEqual([1000]);
    });

    it("time, extras and customer lines", async () => {
      expect(
        (await bad({ labour: [{ id: "l", stage: "Milling", minutes: 2.5 }] })).fields[
          "labour.0.minutes"
        ],
      ).toBe("The time must be a whole number of minutes.");
      expect(
        (await bad({ labour: [{ id: "l", stage: "", minutes: 5 }] })).fields["labour.0.stage"],
      ).toBe("The stage name is needed.");
      expect(
        (await bad({ extras: [{ id: "e", name: "Delivery", amountCents: -5 }] })).fields[
          "extras.0.amountCents"
        ],
      ).toBe("The amount cannot be below zero.");
      expect(
        (await bad({ customerLines: [{ description: "" }] })).fields["customerLines.0.description"],
      ).toBe("The description is needed.");
      expect(
        (await bad({ customerLines: [{ description: "Chairs", quantity: 1.2345 }] })).fields[
          "customerLines.0.quantity"
        ],
      ).toContain("decimal places");
      const tooMany = Array.from({ length: 51 }, (_, i) => ({ description: `Line ${i}` }));
      expect((await bad({ customerLines: tooMany })).fields.customerLines).toContain("at most 50");
    });

    it("an engine refusal lands on the right field", async () => {
      const dupes = await bad({
        materials: [line, { ...line, name: "Cherry" }],
      });
      expect(dupes.fields["materials.1.id"]).toBeTruthy();
      expect(dupes.message).toBe(dupes.fields["materials.1.id"]);
      const huge = await bad({
        materials: [{ ...line, quantity: 1_000_000, unitCostCents: 100_000_000_000 }],
      });
      expect(Object.keys(huge.fields)).toEqual(["price"]);
      expect(huge.fields.price).toBe(huge.message);
    });
  });

  it("keeps blank customer-line units as none, and lines hold only three keys", async () => {
    const quote = await makeQuote(a);
    const res = await put(
      a,
      quote.id,
      worked({
        customerLines: [
          {
            description: "Delivery and setup",
            unit: " ",
            cost: 5,
            amount_cents: 7,
            quantity: null,
          },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect((await json(res)).quote.version.customerLines).toEqual([
      { description: "Delivery and setup", quantity: null, unit: null },
    ]);
  });
});

describe("the fingerprint", () => {
  const input = (): QuoteInput => ({
    shopRateCents: 7104,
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
    labour: [{ id: "l1", stage: "Milling", minutes: 150 }],
    extras: [],
    marginPercent: 30,
    finalRounding: "none",
    depositPercent: 50,
  });
  const parts = (over: Record<string, unknown> = {}) => ({
    input: input(),
    title: "Walnut table",
    customerLines: [{ description: "A table", quantity: 1, unit: "table" }],
    priceCents: 61520,
    depositCents: 30760,
    ...over,
  });

  it("is the SHA-256 of the canonical JSON, and stable for the same contents", () => {
    const f = quoteFingerprint(parts());
    expect(f).toMatch(/^[0-9a-f]{64}$/);
    expect(quoteFingerprint(parts())).toBe(f);
    // Key order and 1.50 against 1.5 do not matter.
    const reordered = { ...input(), marginPercent: 30.0 };
    expect(quoteFingerprint(parts({ input: reordered }))).toBe(f);
    expect(canonicalizeQuote(input())).toContain('"engineVersion"');
  });

  it("changes with the price, a line or the title", () => {
    const f = quoteFingerprint(parts());
    expect(quoteFingerprint(parts({ priceCents: 61521 }))).not.toBe(f);
    expect(quoteFingerprint(parts({ depositCents: 0 }))).not.toBe(f);
    expect(quoteFingerprint(parts({ title: "Walnut tables" }))).not.toBe(f);
    expect(
      quoteFingerprint(
        parts({ customerLines: [{ description: "A big table", quantity: 1, unit: "table" }] }),
      ),
    ).not.toBe(f);
    expect(quoteFingerprint(parts({ customerLines: [] }))).not.toBe(f);
    const more = input();
    more.labour[0]!.minutes = 151;
    expect(quoteFingerprint(parts({ input: more }))).not.toBe(f);
  });
});

describe("the customer's copy", () => {
  it("has exactly its five keys, and its lines only description, quantity and unit", async () => {
    const quote = await makeQuote(a);
    await put(a, quote.id, worked());
    const res = await call(getCopy, `/api/v1/quotes/${quote.id}/customer-copy`, {
      token: a,
      params: ctx(quote.id),
    });
    expect(res.status).toBe(200);
    const { copy } = await json(res);
    expect(Object.keys(copy).sort()).toEqual([
      "depositCents",
      "lines",
      "shopName",
      "title",
      "totalCents",
    ]);
    expect(copy).toEqual({
      shopName: "Alder Demo Shop",
      title: "Walnut table",
      lines: [{ description: "A walnut dining table", quantity: 1, unit: "table" }],
      totalCents: 61520,
      depositCents: 30760,
    });
    for (const l of copy.lines)
      expect(Object.keys(l).sort()).toEqual(["description", "quantity", "unit"]);
    const text = JSON.stringify(copy);
    for (const secret of ["43064", "1200", "Milling", "margin", "markup", "13200", "7104"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("has one line, the title, when the maker wrote none", async () => {
    const quote = await makeQuote(a, { title: "Hall bench" });
    await put(a, quote.id, worked({ title: "Hall bench", customerLines: [] }));
    const { copy } = await json(
      await call(getCopy, `/api/v1/quotes/${quote.id}/customer-copy`, {
        token: a,
        params: ctx(quote.id),
      }),
    );
    expect(copy.lines).toEqual([{ description: "Hall bench", quantity: null, unit: null }]);
  });

  it("is built from its arguments alone, so extra keys cannot ride along", () => {
    const copy = customerCopy({
      shopName: "S",
      title: "T",
      customerLines: [{ description: "d", quantity: 2, unit: "u", costCents: 99 } as never],
      priceCents: 100,
      depositCents: 0,
    });
    expect(Object.keys(copy).sort()).toEqual([
      "depositCents",
      "lines",
      "shopName",
      "title",
      "totalCents",
    ]);
    expect(Object.keys(copy.lines[0]!).sort()).toEqual(["description", "quantity", "unit"]);
  });
});

describe("a sent version", () => {
  it("refuses a draft save with 409, and cannot be deleted", async () => {
    const quote = await makeQuote(a, { title: "Sent one" });
    await put(a, quote.id, worked({ title: "Sent one" }));
    await db.query("update app.quote_versions set sent_at = now() where quote_id = $1", [quote.id]);
    await db.query("update app.quotes set status = 'sent' where id = $1", [quote.id]);

    const res = await put(a, quote.id, worked({ title: "Changed", expectedPriceCents: 61520 }));
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("quote_sent");
    expect(
      (await db.query<{ title: string }>("select title from app.quotes where id = $1", [quote.id]))
        .rows[0]!.title,
    ).toBe("Sent one");

    const del = await call(deleteQuote, `/api/v1/quotes/${quote.id}`, {
      method: "DELETE",
      token: a,
      params: ctx(quote.id),
      body: {},
    });
    expect(del.status).toBe(409);
    expect((await json(del)).error.code).toBe("quote_sent");
    expect((await json(await get(a, quote.id))).quote.version.isDraft).toBe(false);
  });
});

describe("deleting", () => {
  const del = (token: string, id: string) =>
    call(deleteQuote, `/api/v1/quotes/${id}`, {
      method: "DELETE",
      token,
      params: ctx(id),
      body: {},
    });

  it("removes a quote that was never sent, with its versions and lines", async () => {
    const quote = await makeQuote(a, { title: "Delete me" });
    await put(a, quote.id, worked({ title: "Delete me" }));
    const res = await del(a, quote.id);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ deleted: true });
    expect((await get(a, quote.id)).status).toBe(404);
    expect(
      (await db.query("select 1 from app.quote_versions where quote_id = $1", [quote.id])).rowCount,
    ).toBe(0);
    expect((await del(a, quote.id)).status).toBe(404);
  });
});

describe("the list", () => {
  it("lists newest first, with the newest version's price, and filters by status", async () => {
    const token = await signIn(db, "hazel.quotes@example.com");
    await call(shops, "/api/v1/shops", {
      token,
      body: { shopName: "Hazel Demo Shop", yourName: "Demo Person", timeZone: "America/New_York" },
    });
    await setRate(token, 5_500_000);
    const first = await makeQuote(token, { title: "First" });
    const second = await makeQuote(token, { title: "Second" });
    await put(token, first.id, worked({ title: "First" }));
    await db.query("update app.quotes set status = 'approved' where id = $1", [first.id]);
    const all = (await json(await call(listQuotes, "/api/v1/quotes", { token }))).quotes;
    expect(all.map((q: { title: string }) => q.title)).toEqual(["Second", "First"]);
    expect(all[1]).toMatchObject({ status: "approved", priceCents: 61520, depositCents: 30760 });
    expect(all[0]).toMatchObject({ id: second.id, priceCents: 0 });
    const drafts = (await json(await call(listQuotes, "/api/v1/quotes?status=draft", { token })))
      .quotes;
    expect(drafts.map((q: { title: string }) => q.title)).toEqual(["Second"]);
    const bad = await call(listQuotes, "/api/v1/quotes?status=lost", { token });
    expect(bad.status).toBe(400);
  });
});

describe("two shops", () => {
  it("keep their quotes, customers and kinds apart", async () => {
    const mine = await makeQuote(a, { title: "Alder only" });
    const theirs = await makeQuote(b, { title: "Birch only" });
    const bCustomer = (
      await json(
        await call(addCustomer, "/api/v1/customers", {
          token: b,
          body: { name: "Birch Customer" },
        }),
      )
    ).customer;
    const bKind = (
      await json(
        await call(addKind, "/api/v1/job-types", {
          token: b,
          body: { name: "Birch kind", stages: ["Milling"] },
        }),
      )
    ).jobType;
    await put(b, theirs.id, worked({ title: "Birch only" }));

    // A cannot read, save, preview or delete B's quote.
    expect((await get(a, theirs.id)).status).toBe(404);
    expect((await put(a, theirs.id, worked({ title: "Stolen" }))).status).toBe(404);
    expect(
      (
        await call(getCopy, `/api/v1/quotes/${theirs.id}/customer-copy`, {
          token: a,
          params: ctx(theirs.id),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(deleteQuote, `/api/v1/quotes/${theirs.id}`, {
          method: "DELETE",
          token: a,
          params: ctx(theirs.id),
          body: {},
        })
      ).status,
    ).toBe(404);
    expect((await get(a, "not-an-id")).status).toBe(404);
    const stillThere = await db.query<{ title: string }>(
      "select title from app.quotes where id = $1",
      [theirs.id],
    );
    expect(stillThere.rows[0]!.title).toBe("Birch only");
    const aList = (await json(await call(listQuotes, "/api/v1/quotes", { token: a }))).quotes;
    expect(aList.map((q: { id: string }) => q.id)).not.toContain(theirs.id);
    expect(aList.map((q: { id: string }) => q.id)).toContain(mine.id);

    // A cannot attach B's customer or kind to its own quote.
    const newWith = (body: Record<string, unknown>) =>
      call(addQuote, "/api/v1/quotes", { token: a, body });
    expect((await newWith({ title: "Sneaky", customerId: bCustomer.id })).status).toBe(404);
    expect((await newWith({ title: "Sneaky", jobTypeId: bKind.id })).status).toBe(404);
    expect((await put(a, mine.id, worked({ customerId: bCustomer.id }))).status).toBe(404);
    expect((await put(a, mine.id, worked({ jobTypeId: bKind.id }))).status).toBe(404);
    expect((await db.query("select 1 from app.quotes where title = 'Sneaky'")).rowCount).toBe(0);
    const unchanged = await db.query<{ customer_id: string | null; job_type_id: string | null }>(
      "select customer_id, job_type_id from app.quotes where id = $1",
      [mine.id],
    );
    expect(unchanged.rows[0]).toEqual({ customer_id: null, job_type_id: null });
  });
});

describe("events", () => {
  it("has quote_created and quote_deleted, with no titles, names or free text", async () => {
    expect(EVENT_NAMES).toContain("quote_created");
    expect(EVENT_NAMES).toContain("quote_deleted");
    const created = await db.query<{ props: Record<string, unknown> }>(
      "select props from app.events where name = 'quote_created'",
    );
    const deleted = await db.query<{ props: Record<string, unknown> }>(
      "select props from app.events where name = 'quote_deleted'",
    );
    expect(created.rowCount).toBeGreaterThan(0);
    expect(deleted.rowCount).toBeGreaterThan(0);
    expect(created.rows[0]!.props).toEqual({
      has_customer: false,
      has_job_type: expect.any(Boolean),
      stage_count: expect.any(Number),
      engine_version: ENGINE_VERSION,
    });
    expect(deleted.rows[0]!.props).toEqual({ version_count: 1 });
    const all = JSON.stringify([...created.rows, ...deleted.rows]);
    for (const text of ["Walnut", "Oak", "Delete me", "Maple Street", "Alder", "Birch"]) {
      expect(all).not.toContain(text);
    }
  });
});

describe("signing in", () => {
  it("is needed, and the shop must exist", async () => {
    expect((await call(listQuotes, "/api/v1/quotes")).status).toBe(401);
    const newcomer = await signIn(db, "newcomer.quotes@example.com");
    expect((await call(listQuotes, "/api/v1/quotes", { token: newcomer })).status).toBe(409);
  });
});
