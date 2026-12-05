import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshKeptJobs, signOutAndForget } from "@/lib/offline/kept-sync";
import { enqueue } from "@/lib/offline/outbox";
import { FORGET_WAIT_MS, forgetWorkerCopies } from "@/lib/offline/register-worker";
import { startTimer } from "@/lib/offline/timer";
import {
  closeStoreForTests,
  getTimer,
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

  it("asks for the job list as the kept person, and keeps nothing of another person's", async () => {
    await saveProfile({ ...A, jobs: [{ id: "j", title: "T", stages: ["Work"] }], savedAt: 1 });
    fetchMock.mockResolvedValueOnce(
      answer(409, { error: { code: "other_person", message: "Someone else's." } }),
    );
    expect(await refreshKeptJobs(A)).toBe("other_person");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toMatchObject({
      "X-Benchbook-Person": "user-a",
      "X-Benchbook-Shop": "shop-1",
    });
    expect(await getProfile()).toBeNull();

    // A person with no shop now (409 no_shop) is not the kept person in that shop either.
    await saveProfile({ ...A, jobs: [], savedAt: 1 });
    fetchMock.mockResolvedValueOnce(
      answer(409, { error: { code: "no_shop", message: "Set up your shop first." } }),
    );
    expect(await refreshKeptJobs(A)).toBe("other_person");
    expect(await getProfile()).toBeNull();
  });

  it("a page left open for an earlier person never removes the next person's profile", async () => {
    await saveProfile({ ...B, jobs: [], savedAt: 1 });
    fetchMock.mockResolvedValueOnce(
      answer(409, { error: { code: "other_person", message: "Someone else's." } }),
    );
    expect(await refreshKeptJobs(A)).toBe("other_person");
    expect((await getProfile())!.userId).toBe("user-b");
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

  describe("signing out with entries not yet sent", () => {
    const waitingEntry = (userId: string, shopId: string) =>
      enqueue({ userId, shopId, path: "/api/v1/jobs/j/time-entries", body: {} });
    const noSignal = () => fetchMock.mockRejectedValue(new TypeError("offline"));

    it("does not sign out and says how many wait, when the choice has not been made", async () => {
      await saveProfile({ ...A, jobs: [], savedAt: 1 });
      await waitingEntry("user-a", "shop-1");
      await waitingEntry("user-a", "shop-1");
      noSignal();
      expect(await signOutAndForget()).toMatchObject({ ok: false, waiting: 2 });
      expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain("/api/v1/auth/sign-out");
      expect(await getProfile()).not.toBeNull();
      expect(await listItems({ userId: "user-a", shopId: "shop-1" })).toHaveLength(2);
    });

    it("sign out and delete: ends the session, then removes this person's entries, timer and profile", async () => {
      await saveProfile({ ...A, jobs: [], savedAt: 1 });
      await waitingEntry("user-a", "shop-1");
      await startTimer({ userId: "user-a", shopId: "shop-1", jobId: "j", stage: "Design" });
      await waitingEntry("user-b", "shop-2");
      fetchMock.mockResolvedValue(answer(200, { signedOut: true }));
      expect(await signOutAndForget({ deleteWaiting: true })).toEqual({ ok: true });
      // The waiting entry is not sent on the way out.
      expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual(["/api/v1/auth/sign-out"]);
      expect(await getProfile()).toBeNull();
      expect(await listItems({ userId: "user-a", shopId: "shop-1" })).toEqual([]);
      expect(await getTimer("user-a", "shop-1")).toBeNull();
      // Nobody else's entries are touched.
      expect(await listItems({ userId: "user-b", shopId: "shop-2" })).toHaveLength(1);
    });

    it("a failed sign-out deletes nothing, even when the person chose to delete", async () => {
      await saveProfile({ ...A, jobs: [], savedAt: 1 });
      await waitingEntry("user-a", "shop-1");
      fetchMock.mockResolvedValue(answer(500, { error: { code: "x", message: "Try again." } }));
      expect(await signOutAndForget({ deleteWaiting: true })).toEqual({
        ok: false,
        message: "Try again.",
      });
      expect(await getProfile()).not.toBeNull();
      expect(await listItems({ userId: "user-a", shopId: "shop-1" })).toHaveLength(1);
    });

    it("works from the person's ids when the phone kept no profile", async () => {
      await waitingEntry("user-a", "shop-1");
      fetchMock.mockResolvedValue(answer(200, { signedOut: true }));
      const person = { userId: "user-a", shopId: "shop-1" };
      expect(await signOutAndForget({ deleteWaiting: true, person })).toEqual({ ok: true });
      expect(await listItems(person)).toEqual([]);
    });

    it("the person signing out is the one the screen names, never an earlier person still kept", async () => {
      // A left without signing out; B is signed in and signs out before B's list was saved.
      await saveProfile({ ...A, jobs: [], savedAt: 1 });
      await waitingEntry("user-a", "shop-1");
      fetchMock.mockResolvedValue(answer(200, { signedOut: true }));
      const b = { userId: "user-b", shopId: "shop-2" };
      expect(await signOutAndForget({ deleteWaiting: true, person: b })).toEqual({ ok: true });
      expect(await listItems({ userId: "user-a", shopId: "shop-1" })).toHaveLength(1);
      // And without deleting, nothing of A's is sent under B's sign-in.
      fetchMock.mockClear();
      await saveProfile({ ...A, jobs: [], savedAt: 1 });
      expect(await signOutAndForget({ person: b })).toEqual({ ok: true });
      expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual(["/api/v1/auth/sign-out"]);
      expect(await listItems({ userId: "user-a", shopId: "shop-1" })).toHaveLength(1);
    });

    it("a second person on the same phone finds nothing of the first person's, and sends nothing of it", async () => {
      await saveProfile({ ...A, jobs: [], savedAt: 1 });
      await waitingEntry("user-a", "shop-1");
      fetchMock.mockResolvedValue(answer(200, { signedOut: true }));
      await signOutAndForget({ deleteWaiting: true });
      fetchMock.mockClear();
      fetchMock.mockResolvedValue(answer(200, { jobs: { inProgress: [] } }));
      expect(await refreshKeptJobs(B)).toBe("saved");
      expect(await listItems({ userId: "user-b", shopId: "shop-2" })).toEqual([]);
      expect(JSON.stringify(await getProfile())).not.toContain("user-a");
      const { flush } = await import("@/lib/offline/outbox");
      await flush({ userId: "user-b", shopId: "shop-2" });
      expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual(["/api/v1/jobs"]);
    });
  });

  describe("forgetting the worker's copies", () => {
    const ALL = ["benchbook-timer-v1-10", "benchbook-timer-v1-20", "other-site-cache"];
    let names: Set<string>;
    /** A worker in charge of the site. `answer` is what it says back, or nothing at all. */
    const workerInCharge = (answer: ((port: MessagePort) => void) | "throws") => {
      const got: unknown[] = [];
      const active = {
        postMessage: (message: unknown, ports: MessagePort[]) => {
          got.push(message);
          if (answer === "throws") throw new Error("the worker is gone");
          answer(ports[0]!);
        },
      };
      vi.stubGlobal("navigator", {
        serviceWorker: { getRegistration: async () => ({ active }) },
      });
      return got;
    };
    beforeEach(() => {
      names = new Set(ALL);
      vi.stubGlobal("caches", {
        keys: async () => [...names],
        delete: async (name: string) => names.delete(name),
      });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("with no worker to ask, the page deletes every kept generation and nothing else", async () => {
      await forgetWorkerCopies();
      expect([...names]).toEqual(["other-site-cache"]);
    });

    it("with a worker in charge, asks it, waits for its answer and deletes nothing itself", async () => {
      const got = workerInCharge((port) => port.postMessage({ type: "forgotten", ok: true }));
      await forgetWorkerCopies();
      expect(got).toEqual([{ type: "forget" }]);
      // The worker deletes them in its turn. The page deleting too could remove a copy being made.
      expect([...names]).toEqual(ALL);
    });

    it("deletes them itself when the worker says it could not, or cannot be asked", async () => {
      workerInCharge((port) => port.postMessage({ type: "forgotten", ok: false }));
      await forgetWorkerCopies();
      expect([...names]).toEqual(["other-site-cache"]);

      names = new Set(ALL);
      workerInCharge("throws");
      await forgetWorkerCopies();
      expect([...names]).toEqual(["other-site-cache"]);
    });

    it("does not wait for ever for a busy worker, and still deletes nothing itself", async () => {
      vi.useFakeTimers();
      workerInCharge(() => {});
      let over = false;
      const forgetting = forgetWorkerCopies().then(() => (over = true));
      await vi.advanceTimersByTimeAsync(FORGET_WAIT_MS - 1);
      expect(over).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await forgetting;
      expect(over).toBe(true);
      expect([...names]).toEqual(ALL);
    });
  });
});
