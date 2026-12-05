import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enqueue, flush, type Send } from "@/lib/offline/outbox";
import type { OutboxItem, SendResult } from "@/lib/offline/outbox-logic";
import {
  addItem,
  clearTimer,
  closeStoreForTests,
  getTimer,
  listItems,
  OfflineStoreUnavailable,
  removeItem,
  setTimer,
  updateItem,
} from "@/lib/offline/store";
import {
  addManualEntry,
  discardTimer,
  InvalidMinutes,
  startTimer,
  stopTimer,
  TimerAlreadyRunning,
} from "@/lib/offline/timer";

const ME = { userId: "user-a", shopId: "shop-1" };
const JOB = "11111111-1111-4111-8111-111111111111";

beforeEach(async () => {
  await closeStoreForTests();
  globalThis.indexedDB = new IDBFactory();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await closeStoreForTests();
});

const ok: SendResult = { kind: "response", status: 201 };
const put = (n: number, extra: Partial<{ userId: string; shopId: string }> = {}) =>
  enqueue({ ...ME, ...extra, path: "/api/v1/jobs/x/time-entries", body: { n } });

describe("the phone's store", () => {
  it("adds, lists oldest first, updates and removes", async () => {
    const a = await put(1);
    const b = await put(2);
    const c = await put(3);
    expect((await listItems(ME)).map((i) => i.id)).toEqual([a.id, b.id, c.id]);
    await updateItem({ ...b, attempts: 4 });
    expect((await listItems(ME))[1]!.attempts).toBe(4);
    await removeItem(a.id);
    expect((await listItems(ME)).map((i) => i.id)).toEqual([b.id, c.id]);
  });

  it("keeps the order of taps even within one millisecond", async () => {
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    const ids: string[] = [];
    for (let n = 0; n < 8; n++) ids.push((await put(n)).id);
    expect((await listItems(ME)).map((i) => i.id)).toEqual(ids);
  });

  it("does not bring back an item removed while another tab was sending it", async () => {
    const a = await put(1);
    await removeItem(a.id);
    await updateItem({ ...a, attempts: 9 });
    expect(await listItems(ME)).toEqual([]);
  });

  it("refuses a path that is not our API", async () => {
    await expect(
      enqueue({ ...ME, path: "https://example.com/api/v1/x", body: {} }),
    ).rejects.toThrow(/\/api\/v1\//);
  });

  it("keeps the timer by person and shop", async () => {
    const t = { ...ME, jobId: JOB, stage: "sanding", startedAt: 10, clientId: "c" };
    expect(await setTimer(t)).toBe(true);
    expect(await setTimer({ ...t, stage: "other" })).toBe(false);
    expect(await getTimer(ME.userId, ME.shopId)).toEqual(t);
    expect(await getTimer("user-b", ME.shopId)).toBeNull();
    expect(await setTimer({ ...t, stage: "other" }, { replace: true })).toBe(true);
    await clearTimer(ME.userId, ME.shopId);
    expect(await getTimer(ME.userId, ME.shopId)).toBeNull();
  });

  it("rejects with OfflineStoreUnavailable when IndexedDB is missing", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(put(1)).rejects.toBeInstanceOf(OfflineStoreUnavailable);
    await expect(listItems(ME)).rejects.toBeInstanceOf(OfflineStoreUnavailable);
    await expect(getTimer("u", "s")).rejects.toThrow(
      "This phone would not let us save. Stay on this screen until it sends.",
    );
    vi.unstubAllGlobals();
  });

  it("rejects with OfflineStoreUnavailable when IndexedDB throws", async () => {
    vi.stubGlobal("indexedDB", {
      open() {
        throw new Error("SecurityError");
      },
    });
    await expect(put(1)).rejects.toBeInstanceOf(OfflineStoreUnavailable);
    await expect(startTimer({ ...ME, jobId: JOB, stage: "x" })).rejects.toBeInstanceOf(
      OfflineStoreUnavailable,
    );
    vi.unstubAllGlobals();
  });

  it("works again once storage comes back", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(put(1)).rejects.toBeInstanceOf(OfflineStoreUnavailable);
    vi.unstubAllGlobals();
    globalThis.indexedDB = new IDBFactory();
    await expect(put(1)).resolves.toMatchObject({ state: "waiting" });
  });
});

describe("flush", () => {
  it("sends oldest first, one at a time, with the item id as the Idempotency-Key", async () => {
    const items = [await put(1), await put(2), await put(3)];
    const seen: string[] = [];
    let inFlight = 0;
    let most = 0;
    const send: Send = async (item) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await Promise.resolve();
      seen.push(item.id);
      inFlight--;
      return ok;
    };
    const result = await flush({ ...ME, send });
    expect(seen).toEqual(items.map((i) => i.id));
    expect(most).toBe(1);
    expect(result).toEqual({ sent: 3, kept: 0, refused: 0, stoppedBecause: "done" });
    expect(await listItems(ME)).toEqual([]);
  });

  it("sends with JSON and Idempotency-Key headers through fetch", async () => {
    const item = await put(7);
    const fetchMock = vi.fn(async () => new Response("{}", { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await flush(ME);
    vi.unstubAllGlobals();
    expect(result.sent).toBe(1);
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe("/api/v1/jobs/x/time-entries");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect(init.headers).toMatchObject({
      "Content-Type": "application/json",
      "Idempotency-Key": item.id,
    });
    expect(JSON.parse(init.body as string)).toEqual({ n: 7 });
  });

  it("says whose each item is, from the item itself (also for items saved before this rule)", async () => {
    // An item saved by an older version of the app has the same shape: its ids are all it needs.
    await addItem({
      id: "old-item-0001",
      userId: "user-a",
      shopId: "shop-1",
      method: "POST",
      path: "/api/v1/jobs/x/time-entries",
      body: { n: 1 },
      createdAt: 1,
      attempts: 2,
      lastTriedAt: 5,
      state: "waiting",
      refusal: null,
    });
    const fetchMock = vi.fn(async () => new Response("{}", { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    await flush(ME);
    vi.unstubAllGlobals();
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toMatchObject({
      "X-Benchbook-Person": "user-a",
      "X-Benchbook-Shop": "shop-1",
      "Idempotency-Key": "old-item-0001",
    });
    // The body is untouched, so a resend of an item sent before still matches its first send.
    expect(JSON.parse(init.body as string)).toEqual({ n: 1 });
  });

  it("stops when someone else is signed in, and keeps every item exactly as it was", async () => {
    const [a, b] = [await put(1), await put(2)];
    const calls: string[] = [];
    const send: Send = async (item) => {
      calls.push(item.id);
      return {
        kind: "response",
        status: 409,
        error: { code: "other_person", message: "Someone else's." },
      };
    };
    expect(await flush({ ...ME, send })).toEqual({
      sent: 0,
      kept: 2,
      refused: 0,
      stoppedBecause: "other_person",
    });
    expect(calls).toEqual([a.id]);
    const left = await listItems(ME);
    expect(left.map((i) => [i.id, i.state, i.attempts, i.lastTriedAt])).toEqual([
      [a.id, "waiting", 0, null],
      [b.id, "waiting", 0, null],
    ]);
  });

  it("stops at a failed send, keeps it and every later item, and counts the try", async () => {
    const [a, b, c] = [await put(1), await put(2), await put(3)];
    const calls: string[] = [];
    const send: Send = async (item) => {
      calls.push(item.id);
      return item.id === b!.id ? { kind: "network" } : ok;
    };
    const result = await flush({ ...ME, send });
    expect(calls).toEqual([a!.id, b!.id]);
    expect(result).toEqual({ sent: 1, kept: 2, refused: 0, stoppedBecause: "offline" });
    const left = await listItems(ME);
    expect(left.map((i) => i.id)).toEqual([b!.id, c!.id]);
    expect(left[0]).toMatchObject({ attempts: 1, state: "waiting" });
    expect(left[0]!.lastTriedAt).not.toBeNull();
    expect(left[1]).toMatchObject({ attempts: 0, lastTriedAt: null });
  });

  it("stops on a server error and says so", async () => {
    await put(1);
    await put(2);
    const send: Send = async () => ({ kind: "response", status: 503 });
    expect(await flush({ ...ME, send })).toEqual({
      sent: 0,
      kept: 2,
      refused: 0,
      stoppedBecause: "server",
    });
  });

  it("stops on signed out and keeps everything untouched", async () => {
    await put(1);
    await put(2);
    const send: Send = async () => ({ kind: "response", status: 401 });
    expect(await flush({ ...ME, send })).toEqual({
      sent: 0,
      kept: 2,
      refused: 0,
      stoppedBecause: "signed_out",
    });
    expect((await listItems(ME)).map((i) => i.attempts)).toEqual([0, 0]);
  });

  it("marks a refused item with the server's words and carries on", async () => {
    const [a, b, c] = [await put(1), await put(2), await put(3)];
    const send: Send = async (item) =>
      item.id === b!.id
        ? { kind: "response", status: 400, error: { code: "invalid", message: "Pick a stage." } }
        : ok;
    const result = await flush({ ...ME, send });
    expect(result).toEqual({ sent: 2, kept: 0, refused: 1, stoppedBecause: "done" });
    const left = await listItems(ME);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({
      id: b!.id,
      state: "refused",
      refusal: { status: 400, code: "invalid", message: "Pick a stage." },
    });
    void a;
    void c;
    // A refused item is never sent again.
    const again = vi.fn(async () => ok);
    expect((await flush({ ...ME, send: again })).sent).toBe(0);
    expect(again).not.toHaveBeenCalled();
  });

  it("counts an 'already have it' 409 as sent", async () => {
    await put(1);
    const send: Send = async () => ({
      kind: "response",
      status: 409,
      error: { code: "idempotency_replay", message: "Done." },
    });
    expect((await flush({ ...ME, send })).sent).toBe(1);
    expect(await listItems(ME)).toEqual([]);
  });

  it("treats a send that throws as no signal", async () => {
    await put(1);
    const send: Send = async () => {
      throw new Error("boom");
    };
    expect((await flush({ ...ME, send })).stoppedBecause).toBe("offline");
    expect(await listItems(ME)).toHaveLength(1);
  });

  it("never sends or removes another person's or another shop's items", async () => {
    const mine = await put(1);
    const theirs = await put(2, { userId: "user-b" });
    const otherShop = await put(3, { shopId: "shop-2" });
    const sent: string[] = [];
    const send: Send = async (item) => {
      sent.push(item.id);
      return ok;
    };
    const result = await flush({ ...ME, send });
    expect(sent).toEqual([mine.id]);
    expect(result.sent).toBe(1);
    expect((await listItems({ userId: "user-b", shopId: "shop-1" })).map((i) => i.id)).toEqual([
      theirs.id,
    ]);
    expect((await listItems({ userId: "user-a", shopId: "shop-2" })).map((i) => i.id)).toEqual([
      otherShop.id,
    ]);
  });

  it("two flushes at once send each item once", async () => {
    await put(1);
    await put(2);
    const sent: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const send: Send = async (item) => {
      await gate;
      sent.push(item.id);
      return ok;
    };
    const first = flush({ ...ME, send });
    const second = flush({ ...ME, send });
    release();
    const [r1, r2] = await Promise.all([first, second]);
    expect(sent).toHaveLength(2);
    expect(new Set(sent).size).toBe(2);
    expect([r1.stoppedBecause, r2.stoppedBecause].sort()).toEqual(["busy", "done"]);
  });

  it("uses Web Locks when the browser has them, and answers busy if another tab holds the lock", async () => {
    await put(1);
    const request = vi.fn(
      async (_n: string, _o: unknown, cb: (lock: unknown) => Promise<unknown>) => cb(null),
    );
    vi.stubGlobal("navigator", { ...globalThis.navigator, locks: { request } });
    const send = vi.fn(async () => ok);
    const result = await flush({ ...ME, send });
    expect(request).toHaveBeenCalledWith(
      "benchbook-outbox",
      { ifAvailable: true },
      expect.any(Function),
    );
    expect(result.stoppedBecause).toBe("busy");
    expect(send).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("sends under the lock when it is granted", async () => {
    await put(1);
    const request = vi.fn(
      async (_n: string, _o: unknown, cb: (lock: unknown) => Promise<unknown>) => cb({}),
    );
    vi.stubGlobal("navigator", { ...globalThis.navigator, locks: { request } });
    expect((await flush({ ...ME, send: async () => ok })).sent).toBe(1);
    vi.unstubAllGlobals();
  });
});

describe("the timer", () => {
  it("starts, refuses a second one, and survives a restart of the store connection", async () => {
    const t = await startTimer({ ...ME, jobId: JOB, stage: "sanding" });
    expect(t.clientId).toMatch(/^[0-9a-f-]{36}$/);
    await expect(startTimer({ ...ME, jobId: JOB, stage: "finishing" })).rejects.toBeInstanceOf(
      TimerAlreadyRunning,
    );
    await closeStoreForTests(); // like a reload: the data stays, the connection is new
    expect(await getTimer(ME.userId, ME.shopId)).toMatchObject({
      stage: "sanding",
      clientId: t.clientId,
    });
    // Another person or shop has their own timer.
    await expect(
      startTimer({ userId: "user-b", shopId: "shop-1", jobId: JOB, stage: "x" }),
    ).resolves.toBeTruthy();
  });

  it("stopping queues exactly one item and clears the timer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-02T14:00:00.000Z"));
    const t = await startTimer({ ...ME, jobId: JOB, stage: "sanding" });
    vi.setSystemTime(new Date("2026-03-02T15:30:00.000Z"));
    const stopped = await stopTimer(ME);
    expect(stopped).toEqual({
      minutes: 90,
      capped: false,
      clockWentBack: false,
      jobId: JOB,
      stage: "sanding",
    });
    expect(await getTimer(ME.userId, ME.shopId)).toBeNull();
    const items = await listItems(ME);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: t.clientId,
      method: "POST",
      path: `/api/v1/jobs/${JOB}/time-entries`,
      state: "waiting",
      body: {
        clientId: t.clientId,
        stage: "sanding",
        minutes: 90,
        startedAt: "2026-03-02T14:00:00.000Z",
        endedAt: "2026-03-02T15:30:00.000Z",
      },
    });
    expect(await stopTimer(ME)).toBeNull(); // a second stop logs nothing
    expect(await listItems(ME)).toHaveLength(1);
  });

  it("cuts a timer left running for more than seven days and keeps the dates in line", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-01T00:00:00.000Z"));
    await startTimer({ ...ME, jobId: JOB, stage: "sanding" });
    vi.setSystemTime(new Date("2026-03-20T00:00:00.000Z"));
    const stopped = await stopTimer(ME);
    expect(stopped).toMatchObject({ minutes: 10_080, capped: true });
    const body = (await listItems(ME))[0]!.body as { startedAt: string; endedAt: string };
    expect(body.endedAt).toBe("2026-03-08T00:00:00.000Z");
  });

  it("logs one minute when the clock went back, never an end before the start", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-02T14:00:00.000Z"));
    await startTimer({ ...ME, jobId: JOB, stage: "sanding" });
    vi.setSystemTime(new Date("2026-03-02T13:00:00.000Z"));
    expect(await stopTimer(ME)).toMatchObject({ minutes: 1, clockWentBack: true });
    const body = (await listItems(ME))[0]!.body as { startedAt: string; endedAt: string };
    expect(body.endedAt >= body.startedAt).toBe(true);
  });

  it("a failed save on stop leaves the timer running and nothing queued", async () => {
    const t = await startTimer({ ...ME, jobId: JOB, stage: "sanding" });
    const realAdd = IDBObjectStore.prototype.add;
    vi.spyOn(IDBObjectStore.prototype, "add").mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      if (this.name === "outbox") throw new DOMException("disk full", "QuotaExceededError");
      return realAdd.apply(this, args as Parameters<typeof realAdd>);
    });
    await expect(stopTimer(ME)).rejects.toBeInstanceOf(OfflineStoreUnavailable);
    vi.restoreAllMocks();
    expect(await getTimer(ME.userId, ME.shopId)).toMatchObject({ clientId: t.clientId });
    expect(await listItems(ME)).toEqual([]);
    // And stopping again afterwards works.
    expect(await stopTimer(ME)).toMatchObject({ minutes: 1 });
    expect(await listItems(ME)).toHaveLength(1);
  });

  it("discard clears the timer without logging", async () => {
    await startTimer({ ...ME, jobId: JOB, stage: "sanding" });
    await discardTimer(ME);
    expect(await getTimer(ME.userId, ME.shopId)).toBeNull();
    expect(await listItems(ME)).toEqual([]);
  });

  it("adds a manual entry with its own clientId and no start or end", async () => {
    const item = (await addManualEntry({
      ...ME,
      jobId: JOB,
      stage: "sanding",
      minutes: 45,
      note: " Did the legs ",
    })) as OutboxItem;
    expect(item.id).toBe((item.body as { clientId: string }).clientId);
    expect(item.body).toEqual({
      clientId: item.id,
      stage: "sanding",
      minutes: 45,
      note: "Did the legs",
    });
    const plain = await addManualEntry({ ...ME, jobId: JOB, stage: "sanding", minutes: 5 });
    expect(plain.body).not.toHaveProperty("note");
  });

  it("rejects minutes that are not whole numbers in range", async () => {
    for (const minutes of [0, -5, 1.5, 10_081, Number.NaN]) {
      await expect(
        addManualEntry({ ...ME, jobId: JOB, stage: "s", minutes }),
      ).rejects.toBeInstanceOf(InvalidMinutes);
    }
    expect(await listItems(ME)).toEqual([]);
  });

  it("adds an item shape with all the fields", async () => {
    const item: OutboxItem = {
      id: "x",
      userId: "u",
      shopId: "s",
      method: "POST",
      path: "/api/v1/a",
      body: {},
      createdAt: 1,
      attempts: 0,
      lastTriedAt: null,
      state: "waiting",
      refusal: null,
    };
    await addItem(item);
    expect(await listItems({ userId: "u", shopId: "s" })).toEqual([item]);
  });
});
