import { describe, expect, it } from "vitest";
import { Store, memoryLocal } from "../../src/store";
import { Syncer, createDbRemote, pathFor } from "../../src/sync";
import { createFakeDb } from "./fake-db";

function clockFrom(start: number) {
  let t = start;
  return () => new Date(t++ * 1000);
}
const T0 = Date.UTC(2026, 11, 5, 12) / 1000;

function phone(db = createFakeDb(), start = T0, local = memoryLocal()) {
  const store = new Store(local, clockFrom(start));
  const syncer = new Syncer(store, { debounceMs: 1_000_000, retryMs: 1_000_000 });
  return { db, store, syncer, local };
}

describe("paths", () => {
  it("follow the grammar: a viewer's subtree is data/users/<id>/...", () => {
    expect(pathFor("u_1", "shop")).toBe("data/users/u_1/shop");
    expect(pathFor("u_1", "misc")).toBe("data/users/u_1/shop/misc/main");
    expect(pathFor("u_1", "q:qabc")).toBe("data/users/u_1/shop/quotes/qabc");
    expect(pathFor("u_1", "j:jabc")).toBe("data/users/u_1/shop/jobs/jabc");
    // The fake db throws a TypeError for any path with the wrong number of segments.
    const db = createFakeDb();
    for (const key of ["shop", "misc", "q:qabc", "j:jabc"]) {
      expect(() => db.doc(pathFor("u_1", key))).not.toThrow();
    }
  });
});

describe("local first", () => {
  it("keeps changes made before the database answered, and sends them when it does", async () => {
    const { db, store, syncer } = phone();
    store.beginShop();
    store.setRateInput("payYear", "55000");
    const q = store.createQuote();
    expect(syncer.state).toBe("local");
    expect(Object.keys(store.pending).sort()).toEqual(["shop", `q:${q.id}`].sort());
    await syncer.attach(createDbRemote(db, "u_1"));
    expect(store.pending).toEqual({});
    expect(syncer.state).toBe("saved");
    expect(db.data.has("data/users/u_1/shop")).toBe(true);
    expect(db.data.has(`data/users/u_1/shop/quotes/${q.id}`)).toBe(true);
    const shop = db.data.get("data/users/u_1/shop") as { shop: { rate: { payYear: string } } };
    expect(shop.shop.rate.payYear).toBe("55000");
  });

  it("keeps a failed write on the not-yet-saved list, in storage, and sends it later", async () => {
    const { db, store, syncer, local } = phone();
    await syncer.attach(createDbRemote(db, "u_1"));
    db.failWrites = true;
    store.beginShop();
    await syncer.flush();
    expect(store.pending["shop"]).toBe("set");
    expect(syncer.state).toBe("saving");
    // A reload keeps the list.
    const again = new Store(local);
    expect(again.pending["shop"]).toBe("set");
    db.failWrites = false;
    await syncer.flush();
    expect(store.pending).toEqual({});
    expect(syncer.state).toBe("saved");
  });

  it("writes a changed document once, not again when nothing changed", async () => {
    const { db, store, syncer } = phone();
    await syncer.attach(createDbRemote(db, "u_1"));
    store.beginShop();
    await syncer.flush();
    const count = db.writes.length;
    await syncer.flush();
    expect(db.writes.length).toBe(count);
  });

  it("a second phone gets the data back after local storage is cleared", async () => {
    const db = createFakeDb();
    const a = phone(db);
    await a.store.loadSample();
    await a.syncer.attach(createDbRemote(db, "u_1"));
    const b = phone(db, T0 + 5000);
    await b.syncer.attach(createDbRemote(db, "u_1"));
    expect(b.store.state.shop.mode).toBe("sample");
    expect(Object.keys(b.store.state.quotes).sort()).toEqual(
      Object.keys(a.store.state.quotes).sort(),
    );
    expect(Object.keys(b.store.state.jobs)).toHaveLength(5);
    expect(b.store.pending).toEqual({});
  });
});

describe("newest wins", () => {
  it("takes the database copy when it is newer, and sends ours when ours is newer", async () => {
    const db = createFakeDb();
    const a = phone(db, T0);
    a.store.beginShop();
    a.store.setRateInput("payYear", "50000");
    const q = a.store.createQuote();
    await a.syncer.attach(createDbRemote(db, "u_1"));

    // Phone b edits the quote later.
    const b = phone(db, T0 + 100);
    await b.syncer.attach(createDbRemote(db, "u_1"));
    b.store.state.quotes[q.id]!.jobName = "From phone b";
    b.store.commit([`q:${q.id}`]);
    await b.syncer.flush();

    // Phone a hears about it.
    await a.syncer.attach(createDbRemote(db, "u_1"));
    expect(a.store.state.quotes[q.id]!.jobName).toBe("From phone b");

    // Phone a edits offline, later still; its copy wins when it reconnects.
    const offline = new Syncer(a.store, { debounceMs: 1e9, retryMs: 1e9 });
    (a.store as unknown as { last: number }).last = Date.UTC(2026, 11, 5, 13);
    a.store.state.quotes[q.id]!.jobName = "Newest from a";
    a.store.commit([`q:${q.id}`]);
    await offline.attach(createDbRemote(db, "u_1"));
    const stored = db.data.get(`data/users/u_1/shop/quotes/${q.id}`) as { jobName: string };
    expect(stored.jobName).toBe("Newest from a");
  });
});

describe("deletions", () => {
  it("are remembered, so a deleted quote is not brought back by another phone", async () => {
    const db = createFakeDb();
    const a = phone(db, T0);
    a.store.beginShop();
    const q = a.store.createQuote();
    await a.syncer.attach(createDbRemote(db, "u_1"));
    const b = phone(db, T0 + 50);
    await b.syncer.attach(createDbRemote(db, "u_1"));
    expect(b.store.state.quotes[q.id]).toBeDefined();

    a.store.deleteQuote(q.id);
    await a.syncer.flush();
    expect(db.data.has(`data/users/u_1/shop/quotes/${q.id}`)).toBe(false);

    // Phone b still has the old copy and syncs: it is removed there, not re-added.
    await b.syncer.attach(createDbRemote(db, "u_1"));
    expect(b.store.state.quotes[q.id]).toBeUndefined();
    expect(db.data.has(`data/users/u_1/shop/quotes/${q.id}`)).toBe(false);
  });

  it("a delete that failed is retried and an old remote copy is removed", async () => {
    const db = createFakeDb();
    const a = phone(db, T0);
    a.store.beginShop();
    const q = a.store.createQuote();
    await a.syncer.attach(createDbRemote(db, "u_1"));
    db.failWrites = true;
    a.store.deleteQuote(q.id);
    await a.syncer.flush();
    expect(a.store.pending[`q:${q.id}`]).toBe("delete");
    db.failWrites = false;
    // Even after a fresh start the tombstone wins over the older remote copy.
    const again = phone(db, T0 + 500, a.local);
    await again.syncer.attach(createDbRemote(db, "u_1"));
    expect(db.data.has(`data/users/u_1/shop/quotes/${q.id}`)).toBe(false);
    expect(again.store.state.quotes[q.id]).toBeUndefined();
  });

  it("delete everything empties the database copy too", async () => {
    const db = createFakeDb();
    const a = phone(db, T0);
    await a.store.loadSample();
    await a.syncer.attach(createDbRemote(db, "u_1"));
    expect([...db.data.keys()].length).toBeGreaterThan(5);
    a.store.clearAll();
    await a.syncer.flush();
    expect(
      [...db.data.keys()].filter((k) => k.includes("/quotes/") || k.includes("/jobs/")),
    ).toEqual([]);
    const fresh = phone(db, T0 + 9000);
    await fresh.syncer.attach(createDbRemote(db, "u_1"));
    expect(fresh.store.state.shop.mode).toBe("none");
  });
});

describe("limits", () => {
  it("keeps every document well under 256 KiB, even for the made-up shop", async () => {
    const db = createFakeDb();
    const a = phone(db, T0);
    await a.store.loadSample();
    await a.syncer.attach(createDbRemote(db, "u_1"));
    for (const [path, body] of db.data) {
      expect(JSON.stringify(body).length, path).toBeLessThan(64 * 1024);
    }
  });

  it("a read that never answers does not block the page", async () => {
    const { store, syncer } = phone();
    const stuck = {
      readAll: () => new Promise<never>(() => undefined),
      write: async () => undefined,
      remove: async () => undefined,
    };
    store.beginShop();
    const quick = new Syncer(store, { debounceMs: 1e9, retryMs: 1e9, readTimeoutMs: 20 });
    await quick.attach(stuck);
    expect(quick.state).toBe("saving");
    expect(store.pending["shop"]).toBe("set");
    syncer.dispose();
    quick.dispose();
  });
});
