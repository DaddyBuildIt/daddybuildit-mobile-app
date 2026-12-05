import "fake-indexeddb/auto";
import { act, renderHook, waitFor } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enqueue } from "@/lib/offline/outbox";
import { closeStoreForTests, getTimer, listItems } from "@/lib/offline/store";
import { useOutbox } from "@/lib/offline/use-outbox";
import { useTimer } from "@/lib/offline/use-timer";

const ME = { userId: "user-a", shopId: "shop-1" };
const JOB = "11111111-1111-4111-8111-111111111111";
const body = (n: number) => ({ ...ME, path: "/api/v1/jobs/x/time-entries", body: { n } });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  await closeStoreForTests();
  globalThis.indexedDB = new IDBFactory();
  fetchMock = vi.fn(async () => new Response("{}", { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  await closeStoreForTests();
});

const setOnline = (value: boolean) => {
  Object.defineProperty(navigator, "onLine", { value, configurable: true });
  window.dispatchEvent(new Event(value ? "online" : "offline"));
};

describe("useOutbox", () => {
  it("sends what is waiting when the screen opens", async () => {
    await enqueue(body(1));
    await enqueue(body(2));
    const { result } = renderHook(() => useOutbox(ME));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.waiting).toBe(0));
    expect(result.current.storeAvailable).toBe(true);
    expect(result.current.sending).toBe(false);
  });

  it("flushes after something is saved", async () => {
    const { result } = renderHook(() => useOutbox(ME));
    await waitFor(() => expect(result.current.sending).toBe(false));
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => {
      await enqueue(body(1));
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });

  it("keeps entries while offline, then sends them once when the signal comes back", async () => {
    setOnline(false);
    await enqueue(body(1));
    const { result } = renderHook(() => useOutbox(ME));
    await waitFor(() => expect(result.current.waiting).toBe(1));
    expect(result.current.online).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    act(() => setOnline(true));
    await waitFor(() => expect(result.current.waiting).toBe(0));
    expect(result.current.online).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends again when the page comes back to the front", async () => {
    fetchMock.mockImplementation(async () => {
      throw new TypeError("no signal");
    });
    await enqueue(body(1));
    const { result } = renderHook(() => useOutbox(ME));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.sending).toBe(false));
    fetchMock.mockImplementation(async () => new Response("{}", { status: 201 }));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(result.current.waiting).toBe(0));
  });

  it("retries on a backoff timer while entries wait", async () => {
    let calls = 0;
    fetchMock.mockImplementation(async () => {
      calls++;
      if (calls < 3) throw new TypeError("no signal");
      return new Response("{}", { status: 201 });
    });
    await enqueue(body(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { result } = renderHook(() => useOutbox(ME));
    await vi.waitFor(() => expect(calls).toBe(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    await vi.waitFor(() => expect(calls).toBe(2));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    await vi.waitFor(() => expect(calls).toBe(3));
    await vi.waitFor(() => expect(result.current.waiting).toBe(0));
  });

  it("does not keep trying after sign-out", async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(JSON.stringify({ error: { code: "x", message: "y" } }), { status: 401 }),
    );
    await enqueue(body(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { result } = renderHook(() => useOutbox(ME));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(result.current.waiting).toBe(1));
  });

  it("lists refused entries and lets the maker remove one", async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(JSON.stringify({ error: { code: "invalid", message: "Pick a stage." } }), {
          status: 400,
        }),
    );
    await enqueue(body(1));
    const { result } = renderHook(() => useOutbox(ME));
    await waitFor(() => expect(result.current.refused).toHaveLength(1));
    expect(result.current.refused[0]!.refusal?.message).toBe("Pick a stage.");
    expect(result.current.waiting).toBe(0);
    const id = result.current.refused[0]!.id;
    await act(async () => {
      await result.current.dismissRefused(id);
    });
    expect(result.current.refused).toHaveLength(0);
    expect(await listItems(ME)).toEqual([]);
  });

  it("flushNow tries even when the browser says offline", async () => {
    await enqueue(body(1));
    setOnline(false);
    const { result } = renderHook(() => useOutbox(ME));
    await waitFor(() => expect(result.current.waiting).toBe(1));
    await act(async () => {
      await result.current.flushNow();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.waiting).toBe(0);
  });

  it("reports when the phone would not let us save", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const { result } = renderHook(() => useOutbox(ME));
    await waitFor(() => expect(result.current.storeAvailable).toBe(false));
  });

  it("removes its listeners and timers when the screen closes", async () => {
    const addWin = vi.spyOn(window, "addEventListener");
    const removeWin = vi.spyOn(window, "removeEventListener");
    const addDoc = vi.spyOn(document, "addEventListener");
    const removeDoc = vi.spyOn(document, "removeEventListener");
    fetchMock.mockImplementation(async () => {
      throw new TypeError("no signal");
    });
    await enqueue(body(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { unmount } = renderHook(() => useOutbox(ME));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1)); // the backoff timer
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    const names = ["online", "offline", "visibilitychange"];
    for (const [name] of [...addWin.mock.calls, ...addDoc.mock.calls]) {
      if (!names.includes(name as string)) continue;
      const removed = [...removeWin.mock.calls, ...removeDoc.mock.calls].some(([n]) => n === name);
      expect(removed, String(name)).toBe(true);
    }
    // No more sends after the screen is gone, even when the signal returns.
    act(() => setOnline(true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("useTimer", () => {
  it("starts, ticks once a minute, survives a reload, and stops into the outbox", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-03-02T14:00:00.000Z"));
    const first = renderHook(() => useTimer(ME));
    expect(first.result.current.running).toBeNull();
    await act(async () => {
      await first.result.current.start(JOB, "sanding");
    });
    expect(first.result.current.running).toMatchObject({ jobId: JOB, stage: "sanding" });
    expect(first.result.current.elapsedMinutes).toBe(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3 * 60_000);
    });
    expect(first.result.current.elapsedMinutes).toBe(3);

    // A reload: a new component reads the same timer.
    first.unmount();
    const second = renderHook(() => useTimer(ME));
    await vi.waitFor(() => expect(second.result.current.running).not.toBeNull());
    expect(second.result.current.elapsedMinutes).toBe(3);

    // The page comes back to the front after the phone slept.
    vi.setSystemTime(new Date("2026-03-02T14:20:30.000Z"));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(second.result.current.elapsedMinutes).toBe(20);

    let stopped: Awaited<ReturnType<typeof second.result.current.stop>> = null;
    await act(async () => {
      stopped = await second.result.current.stop();
    });
    expect(stopped).toMatchObject({ minutes: 21 });
    expect(second.result.current.running).toBeNull();
    expect(second.result.current.elapsedMinutes).toBe(0);
    expect(await listItems(ME)).toHaveLength(1);
    expect(await getTimer(ME.userId, ME.shopId)).toBeNull();
  });

  it("refuses to start a second timer", async () => {
    const { result } = renderHook(() => useTimer(ME));
    await act(async () => {
      await result.current.start(JOB, "sanding");
    });
    await expect(result.current.start(JOB, "finishing")).rejects.toThrow(
      /Stop the running timer first/,
    );
  });

  it("discard throws the timer away and logs nothing", async () => {
    const { result } = renderHook(() => useTimer(ME));
    await act(async () => {
      await result.current.start(JOB, "sanding");
    });
    await act(async () => {
      await result.current.discard();
    });
    expect(result.current.running).toBeNull();
    expect(await listItems(ME)).toEqual([]);
  });

  it("stops its clock when it unmounts", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const { result, unmount } = renderHook(() => useTimer(ME));
    await act(async () => {
      await result.current.start(JOB, "sanding");
    });
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("useOutbox when another page is sending", () => {
  it("looks again soon instead of leaving an entry waiting until something else triggers a send", async () => {
    // The other page holds the sending turn once, and read its list before our entry was saved.
    let held = true;
    vi.stubGlobal("navigator", {
      onLine: true,
      locks: {
        request: async (_n: string, _o: unknown, cb: (lock: unknown) => Promise<unknown>) => {
          const lock = held ? null : {};
          held = false;
          return cb(lock);
        },
      },
    });
    await enqueue(body(1));
    const { result } = renderHook(() => useOutbox(ME));
    await waitFor(() => expect(result.current.waiting).toBe(1));
    expect(fetchMock).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.waiting).toBe(0), { timeout: 4000 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("useOutbox before the page knows who is signed in", () => {
  it("sends nothing while it may not send, not even when asked to, then sends once when it may", async () => {
    await enqueue(body(1));
    let canSend = false;
    const { result, rerender } = renderHook(() => useOutbox({ ...ME, canSend }));
    await waitFor(() => expect(result.current.waiting).toBe(1));
    await act(async () => {
      await result.current.flushNow();
    });
    window.dispatchEvent(new Event("online"));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(fetchMock).not.toHaveBeenCalled();

    canSend = true;
    rerender();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.waiting).toBe(0));
  });

  it("says so, keeps the entries and does not keep trying when someone else is signed in", async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({ error: { code: "other_person", message: "Someone else's." } }),
          { status: 409 },
        ),
    );
    await enqueue(body(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { result } = renderHook(() => useOutbox(ME));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(result.current.otherPerson).toBe(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.waiting).toBe(1);
    expect(result.current.refused).toEqual([]);
  });
});
