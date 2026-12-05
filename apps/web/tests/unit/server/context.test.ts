// @vitest-environment node
import type { DbConnection } from "@benchbook/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as shops } from "@/app/api/v1/shops/route";
import { api } from "@/server/api";
import { call, signIn, startServer, stopServer } from "./harness";

// Pages read the request through next/headers and leave through redirect().
// Here each test sets the request headers, and redirect throws like Next's does.
const request = { headers: new Headers() };
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`redirect ${to}`), { redirectTo: to });
  },
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  // React's per-request cache only works inside a render; each call is a new request here.
  cache: <T>(fn: T) => fn,
}));

const { requireShop, requireUser, getSession, resolveShop, resolveUser } =
  await import("@/server/context");

let db: DbConnection;
let tokenA: string;
let tokenB: string;
let shopBId: string;

const visit = (path: string, token?: string) => {
  request.headers = new Headers({ "x-bb-path": path });
  if (token) request.headers.set("cookie", `bb_session=${token}`);
};

const redirectOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { redirectTo?: string }).redirectTo ?? `threw ${String(e)}`;
  }
  return "no redirect";
};

beforeAll(async () => {
  db = await startServer();
  tokenA = await signIn(db, "alder.demo@example.com");
  tokenB = await signIn(db, "birch.demo@example.com");
  for (const [token, name] of [
    [tokenA, "Alder Demo Shop"],
    [tokenB, "Birch Demo Shop"],
  ] as const) {
    const res = await call(shops, "/api/v1/shops", {
      token,
      body: { shopName: name, yourName: "Demo Person", timeZone: "America/Chicago" },
    });
    expect(res.status).toBe(201);
  }
  const b = await resolveShop((await resolveUser(tokenB))!);
  shopBId = b!.shop.id;
  // Each shop gets a customer, written as its own owner through the context.
  for (const token of [tokenA, tokenB]) {
    const ctx = (await resolveShop((await resolveUser(token))!))!;
    await ctx.run((tx) =>
      tx.query("insert into app.customers (org_id, name) values ($1, $2)", [
        ctx.shop.id,
        `Customer of ${ctx.shop.name}`,
      ]),
    );
  }
});
afterAll(async () => {
  await stopServer(db);
});

describe("requireShop in pages", () => {
  it("gives the signed-in person's own shop and role", async () => {
    visit("/app", tokenA);
    const ctx = await requireShop();
    expect(ctx.user.email).toBe("alder.demo@example.com");
    expect(ctx.shop.name).toBe("Alder Demo Shop");
    expect(ctx.role).toBe("owner");
  });

  it("never lets shop A's person read shop B's rows through the context", async () => {
    visit("/app", tokenA);
    const ctx = await requireShop();
    const all = await ctx.run((tx) =>
      tx.query<{ name: string; org_id: string }>("select name, org_id from app.customers"),
    );
    expect(all.rows.map((r) => r.name)).toEqual(["Customer of Alder Demo Shop"]);
    // Even asking for shop B's rows by id finds nothing.
    const asked = await ctx.run((tx) =>
      tx.query("select * from app.customers where org_id = $1", [shopBId]),
    );
    expect(asked.rows).toEqual([]);
    const shopsSeen = await ctx.run((tx) =>
      tx.query<{ name: string }>("select name from app.organizations"),
    );
    expect(shopsSeen.rows.map((r) => r.name)).toEqual(["Alder Demo Shop"]);
  });

  it("never lets shop A's person write into shop B", async () => {
    visit("/app", tokenA);
    const ctx = await requireShop();
    await expect(
      ctx.run((tx) =>
        tx.query("insert into app.customers (org_id, name) values ($1, 'Sneaky Demo')", [shopBId]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    const changed = await ctx.run((tx) =>
      tx.query("update app.customers set name = 'Changed Demo' where org_id = $1", [shopBId]),
    );
    expect(changed.rowCount).toBe(0);
  });

  it("sends a visitor with no session to /sign-in, coming back to where they were headed", async () => {
    visit("/app/quotes?tab=sent");
    expect(await redirectOf(requireShop())).toBe("/sign-in?next=%2Fapp%2Fquotes%3Ftab%3Dsent");
    visit("/app/jobs", "not-a-real-token");
    expect(await redirectOf(requireUser())).toBe("/sign-in?next=%2Fapp%2Fjobs");
  });

  it("never builds an open redirect from the path header", async () => {
    visit("//evil.example/steal");
    expect(await redirectOf(requireShop())).toBe("/sign-in");
  });

  it("sends a signed-in person with no shop to /welcome", async () => {
    const token = await signIn(db, "cedar.demo@example.com");
    visit("/app/more", token);
    expect(await redirectOf(requireShop())).toBe("/welcome?next=%2Fapp%2Fmore");
    visit("/app", token);
    expect(await redirectOf(requireShop())).toBe("/welcome");
  });

  it("getSession is null when signed out, and the person when signed in", async () => {
    visit("/");
    expect(await getSession()).toBeNull();
    visit("/", tokenB);
    expect((await getSession())?.user.email).toBe("birch.demo@example.com");
  });
});

describe("shop routes", () => {
  // A route that would happily use any shop id the client sent, if the context let it.
  const list = api.get({
    auth: "shop",
    handler: async ({ shop, run }) => {
      const r = await run((tx) =>
        tx.query<{ name: string }>("select name from app.customers order by name"),
      );
      return { shop: shop.name, customers: r.rows.map((x) => x.name) };
    },
  });

  it("get the shop from the person's membership, whatever the request claims", async () => {
    const res = await call(list, `/api/v1/customers?org_id=${shopBId}`, {
      token: tokenA,
      headers: { "x-org-id": shopBId },
    });
    expect(await res.json()).toEqual({
      shop: "Alder Demo Shop",
      customers: ["Customer of Alder Demo Shop"],
    });
  });

  it("pick a preferred shop only when the person belongs to it (for a later shop switch)", async () => {
    const a = (await resolveUser(tokenA))!;
    const ctx = await resolveShop(a, { preferredShopId: shopBId });
    expect(ctx!.shop.name).toBe("Alder Demo Shop");
  });
});
