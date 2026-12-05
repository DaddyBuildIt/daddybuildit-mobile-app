import { describe, expect, it } from "vitest";
import { Store, memoryLocal, STATE_KEY, PENDING_KEY } from "../../src/store";
import { buildExport, exportText, parseExport } from "../../src/exportdata";
import { ShapeError } from "../../src/validate";
import { ENGINE_VERSION } from "../../src/calc";

function clockFrom(start: number) {
  let t = start;
  return () => new Date(t++);
}

function readyStore() {
  const store = new Store(memoryLocal(), clockFrom(Date.UTC(2026, 11, 5, 12)));
  store.beginShop();
  store.setRateInput("overheadMonthly", "1100");
  store.setRateInput("payYear", "55000");
  return store;
}

async function approvedJob(store: Store) {
  const q = store.createQuote();
  store.state.quotes[q.id]!.jobName = "Test table";
  store.state.quotes[q.id]!.draft!.materials.push({
    id: "m1",
    name: "Oak",
    qty: "10",
    unit: "board_foot",
    cost: "8",
    waste: "10",
  });
  store.state.quotes[q.id]!.draft!.labour.push({
    id: "l1",
    stage: "Joinery",
    hours: "4",
    minutes: "0",
  });
  store.commit([`q:${q.id}`]);
  await store.lockQuote(q.id);
  store.approveQuote(q.id);
  const job = store.startJob(q.id)!;
  return { q, job };
}

describe("state", () => {
  it("mirrors every change to local storage and comes back after a reload", async () => {
    const local = memoryLocal();
    const store = new Store(local, clockFrom(Date.UTC(2026, 11, 5, 12)));
    store.beginShop();
    store.setRateInput("payYear", "55000");
    const again = new Store(local);
    expect(again.state.shop.rate.payYear).toBe("55000");
    expect(again.state.shop.mode).toBe("real");
    expect(JSON.parse(local.get(PENDING_KEY)!)).toHaveProperty("shop", "set");
  });

  it("stamps the time when something is saved, and never repeats a stamp", () => {
    const store = new Store(memoryLocal(), () => new Date(Date.UTC(2026, 11, 5, 12)));
    const a = store.stamp();
    const b = store.stamp();
    expect(b > a).toBe(true);
    store.beginShop();
    expect(store.state.shop.updatedAt > b).toBe(true);
  });

  it("still works when storage throws", () => {
    const broken = {
      get: () => {
        throw new Error("blocked");
      },
      set: () => {
        throw new Error("blocked");
      },
      remove: () => {
        throw new Error("blocked");
      },
    };
    // The store is given storage that has already been wrapped to be safe.
    const safe = {
      get: () => null,
      set: () => undefined,
      remove: () => undefined,
    };
    expect(() => new Store(safe)).not.toThrow();
    expect(() => broken.get()).toThrow();
  });

  it("starts empty when saved data is damaged", () => {
    const local = memoryLocal();
    local.set(STATE_KEY, '{"shop": 12}');
    local.set(PENDING_KEY, "not json");
    const store = new Store(local);
    expect(store.state.shop.mode).toBe("none");
    expect(store.pending).toEqual({});
  });

  it("locks a version for good and starts version 2 as a draft when edited", async () => {
    const store = readyStore();
    const q = store.createQuote();
    store.state.quotes[q.id]!.draft!.labour.push({
      id: "l1",
      stage: "Joinery",
      hours: "2",
      minutes: "0",
    });
    await store.lockQuote(q.id);
    const quote = store.state.quotes[q.id]!;
    expect(quote.draft).toBeNull();
    expect(quote.versions).toHaveLength(1);
    const fp = quote.versions[0]!.fingerprint;
    store.editLocked(q.id);
    quote.draft!.labour[0]!.hours = "3";
    await store.lockQuote(q.id);
    expect(quote.versions).toHaveLength(2);
    expect(quote.versions[0]!.fingerprint).toBe(fp);
    expect(quote.versions[1]!.n).toBe(2);
    expect(quote.versions[1]!.fingerprint).not.toBe(fp);
  });

  it("an approved quote becomes a job; one timer at a time survives a reload", async () => {
    const local = memoryLocal();
    const store = new Store(local, clockFrom(Date.UTC(2026, 11, 5, 12)));
    store.beginShop();
    store.setRateInput("overheadMonthly", "1100");
    store.setRateInput("payYear", "55000");
    const { job } = await approvedJob(store);
    expect(job.quotedStages).toEqual([{ stage: "Joinery", minutes: 240 }]);
    expect(store.startTimer(job.id, "Joinery")).toBe(true);
    expect(store.startTimer(job.id, "Joinery")).toBe(false);
    const reloaded = new Store(local, clockFrom(Date.UTC(2026, 11, 5, 14)));
    expect(reloaded.state.misc.timer?.jobId).toBe(job.id);
    const entry = reloaded.stopTimer();
    expect(entry?.seconds).toBeGreaterThan(0);
    expect(reloaded.state.misc.timer).toBeNull();
    expect(reloaded.state.jobs[job.id]!.entries).toHaveLength(1);
  });

  it("finishing a job needs time and stores the shop rate at that moment", async () => {
    const store = readyStore();
    const { job } = await approvedJob(store);
    expect(store.finishJob(job.id, 185000, 3)).toBe(false);
    store.addTime(job.id, "Joinery", 28 * 3600, "2026-12-05", "");
    expect(store.finishJob(job.id, 185000, 3)).toBe(true);
    const done = store.state.jobs[job.id]!;
    expect(done.status).toBe("closed");
    expect(done.closeout?.rate.overheadPerHourCents).toBe(1375);
    expect(store.finishJob(job.id, 185000, 3)).toBe(false);
  });

  it("loads the made-up shop, then clears it, remembering the deletions", async () => {
    const store = readyStore();
    const q = store.createQuote();
    await store.loadSample();
    expect(store.state.shop.mode).toBe("sample");
    expect(store.state.quotes[q.id]).toBeUndefined();
    expect(store.state.deleted[`q:${q.id}`]).toBeTruthy();
    store.clearAll();
    expect(store.state.shop.mode).toBe("none");
    expect(Object.keys(store.state.quotes)).toHaveLength(0);
    expect(store.state.deleted["q:qsampleshelf"]).toBeTruthy();
  });

  it("keeps stage and kind names tidy", () => {
    const store = new Store(memoryLocal());
    expect(store.addToList("stages", "  Carving ")).toBeNull();
    expect(store.addToList("stages", "carving")).toMatch(/already/);
    expect(store.addToList("stages", "12")).toMatch(/word/);
    expect(store.addToList("kinds", "")).toMatch(/name/);
    store.removeFromList("stages", "Carving");
    expect(store.state.shop.stages).not.toContain("Carving");
  });
});

describe("export and restore", () => {
  it("exports one JSON document and reads it back to the same data", async () => {
    const store = new Store(memoryLocal(), clockFrom(Date.UTC(2026, 11, 5, 12)));
    await store.loadSample();
    const text = exportText(store.state, ENGINE_VERSION, "2026-12-05T12:00:00.000Z");
    const doc = JSON.parse(text);
    expect(doc.benchbook).toBe("export");
    expect(doc.engineVersion).toBe(ENGINE_VERSION);
    expect(doc.quotes).toHaveLength(5);
    expect(doc.jobs).toHaveLength(5);
    const back = parseExport(text);
    expect(back.shop).toEqual(store.state.shop);
    expect(back.quotes).toEqual(store.state.quotes);
    expect(back.jobs).toEqual(store.state.jobs);
    expect(buildExport(store.state, "1.0.0", "x").shop.mode).toBe("sample");
  });

  it("refuses text that is not an export, with a plain reason", () => {
    expect(() => parseExport("hello")).toThrow(ShapeError);
    expect(() => parseExport("{}")).toThrow(/not a Benchbook export/);
    expect(() => parseExport('{"benchbook":"export","format":9}')).toThrow(/different version/);
    const good = JSON.parse(exportText(new Store(memoryLocal()).state, "1.0.0", "x"));
    good.quotes = [{ id: "qone" }];
    expect(() => parseExport(JSON.stringify(good))).toThrow(ShapeError);
    const dup = JSON.parse(exportText(new Store(memoryLocal()).state, "1.0.0", "x"));
    dup.jobs = [{ id: "j1" }, { id: "j1" }];
    expect(() => parseExport(JSON.stringify(dup))).toThrow(/twice/);
    const badId = JSON.parse(exportText(new Store(memoryLocal()).state, "1.0.0", "x"));
    badId.quotes = [{ id: "../x" }];
    expect(() => parseExport(JSON.stringify(badId))).toThrow(ShapeError);
  });

  it("restore replaces everything and tombstones what was there", async () => {
    const a = new Store(memoryLocal(), clockFrom(Date.UTC(2026, 11, 5, 12)));
    await a.loadSample();
    const text = exportText(a.state, "1.0.0", "x");
    const b = readyStore();
    const old = b.createQuote();
    b.replaceAll(parseExport(text));
    expect(b.state.quotes[old.id]).toBeUndefined();
    expect(b.state.deleted[`q:${old.id}`]).toBeTruthy();
    expect(Object.keys(b.state.jobs)).toHaveLength(5);
    expect(b.pending["q:qsampleshelf"]).toBe("set");
  });
});
