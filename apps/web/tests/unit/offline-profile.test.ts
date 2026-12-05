import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshKeptJobs, signOutAndForget } from "@/lib/offline/kept-sync";
import { enqueue } from "@/lib/offline/outbox";
import {
  closeStoreForTests,
  forgetProfile,
  getProfile,
  listItems,
  saveProfile,
} from "@/lib/offline/store";

const A = { userId: "user-a", shopId: "shop-1", email: "a@example.com" };
const B = { userId: "user-b", shopId: "shop-2", email: "b@example.com" };
const JOBS_A = {
  jobs: {
    inProgress: [{ id: "job-a", title: "A's table", stages: ["Design", "Milling"] }],
    closed: [{ id: "job-old", title: "Old", stages: ["Work"] }],
  },
};

let fetchMock: ReturnType<typeof vi.fn>;
const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(async () => {
  await closeStoreForTests();
  globalThis.indexedDB = new IDBFactory();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await closeStoreForTests();
});

describe("what the phone keeps for the timer page", () => {
  it("saves the person and their timeable jobs, and replaces them for the next person", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, JOBS_A));
    expect(await refreshKeptJobs(A)).toBe("saved");
    const kept = await getProfile();
    expect(kept).toMatchObject({ userId: "user-a", shopId: "shop-1", email: "a@example.com" });
    expect(kept!.jobs).toEqual([
      { id: "job-a", title: "A's table", stages: ["Design", "Milling"] },
    ]);

    fetchMock.mockResolvedValueOnce(answer(200, { jobs: { inProgress: [] } }));
    expect(await refreshKeptJobs(B)).toBe("saved");
    const next = await getProfile();
    expect(next!.userId).toBe("user-b");
    expect(JSON.stringify(next)).not.toContain("A's table");
  });

  it("forgets everything when the server says signed out", async () => {
    await saveProfile({ ...A, jobs: [], savedAt: 1 });
    fetchMock.mockResolvedValueOnce(answer(401, { error: { code: "signed_out", message: "x" } }));
    expect(await refreshKeptJobs(A)).toBe("signed_out");
    expect(await getProfile()).toBeNull();
  });

  it("keeps what it has when there is no signal or the server is down", async () => {
    await saveProfile({ ...A, jobs: [{ id: "j", title: "T", stages: ["Work"] }], savedAt: 1 });
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    expect(await refreshKeptJobs(A)).toBe("no_signal");
    fetchMock.mockResolvedValueOnce(answer(500, { error: { code: "x", message: "down" } }));
    expect(await refreshKeptJobs(A)).toBe("failed");
    expect((await getProfile())!.jobs).toHaveLength(1);
  });

  it("signing out sends what is waiting, ends the session, then forgets the person", async () => {
    await saveProfile({ ...A, jobs: [], savedAt: 1 });
    await enqueue({
      userId: "user-a",
      shopId: "shop-1",
      path: "/api/v1/jobs/j/time-entries",
      body: {},
    });
    fetchMock.mockResolvedValue(answer(200, { ok: true }));
    expect(await signOutAndForget()).toEqual({ ok: true });
    expect(await getProfile()).toBeNull();
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls).toEqual(["/api/v1/jobs/j/time-entries", "/api/v1/auth/sign-out"]);
    expect(await listItems({ userId: "user-a", shopId: "shop-1" })).toEqual([]);
  });

  it("a failed sign-out forgets nothing", async () => {
    await saveProfile({ ...A, jobs: [], savedAt: 1 });
    fetchMock.mockResolvedValue(answer(500, { error: { code: "x", message: "Try again." } }));
    expect(await signOutAndForget()).toEqual({ ok: false, message: "Try again." });
    expect(await getProfile()).not.toBeNull();
  });

  it("a second person never sees the first person's waiting entries", async () => {
    await enqueue({
      userId: "user-a",
      shopId: "shop-1",
      path: "/api/v1/jobs/j/time-entries",
      body: {},
    });
    await forgetProfile();
    expect(await listItems({ userId: "user-b", shopId: "shop-2" })).toEqual([]);
    expect(await listItems({ userId: "user-a", shopId: "shop-1" })).toHaveLength(1);
  });
});
