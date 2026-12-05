import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notifyJobsChanged } from "@/lib/offline/changes";
import { changesKeptJobs } from "@/lib/offline/kept-jobs";
import {
  KEPT_MIN_GAP_MS,
  KEPT_REFRESH_EVERY_MS,
  startKeptRefresh,
  type KeptRefreshReason,
} from "@/lib/offline/kept-refresh";

/** The jobs kept for the no-signal timer, refreshed on a fake clock. */

let stop: (() => void) | null = null;
let seen: KeptRefreshReason[];
let visible: boolean;
let online: boolean;

const run = (reason: KeptRefreshReason) => {
  seen.push(reason);
};
const begin = (fn: (r: KeptRefreshReason) => Promise<unknown> | void = run) => {
  stop = startKeptRefresh(fn);
};
const setVisible = (value: boolean) => {
  visible = value;
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-05T15:00:00Z"));
  seen = [];
  visible = true;
  online = true;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
    visible ? "visible" : "hidden",
  );
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
});
afterEach(() => {
  stop?.();
  stop = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("refreshing the kept jobs while the app is open", () => {
  it("refreshes when the app opens, then every five minutes while it is in front", async () => {
    begin();
    expect(seen).toEqual(["open"]);
    await vi.advanceTimersByTimeAsync(KEPT_REFRESH_EVERY_MS - 1);
    expect(seen).toEqual(["open"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual(["open", "tick"]);
    await vi.advanceTimersByTimeAsync(KEPT_REFRESH_EVERY_MS * 3);
    expect(seen.filter((r) => r === "tick")).toHaveLength(4);
  });

  it("does nothing, and sets no timer, while the page is hidden", async () => {
    begin();
    setVisible(false);
    expect(vi.getTimerCount()).toBe(0);
    seen.length = 0;
    await vi.advanceTimersByTimeAsync(KEPT_REFRESH_EVERY_MS * 10);
    expect(seen).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refreshes when the app comes back to the front and starts the five minutes again", async () => {
    begin();
    setVisible(false);
    await vi.advanceTimersByTimeAsync(KEPT_REFRESH_EVERY_MS * 2);
    seen.length = 0;
    setVisible(true);
    expect(seen).toEqual(["visible"]);
    await vi.advanceTimersByTimeAsync(KEPT_REFRESH_EVERY_MS);
    expect(seen).toEqual(["visible", "tick"]);
  });

  it("does not refresh again when the app comes to the front twice within 30 seconds", async () => {
    begin();
    setVisible(false);
    await vi.advanceTimersByTimeAsync(KEPT_MIN_GAP_MS - 1000);
    seen.length = 0;
    setVisible(true);
    expect(seen).toEqual([]);
    setVisible(false);
    await vi.advanceTimersByTimeAsync(2000);
    setVisible(true);
    expect(seen).toEqual(["visible"]);
  });

  it("refreshes at once after a job is started or changes state, even right after another refresh", async () => {
    begin();
    await vi.advanceTimersByTimeAsync(0);
    notifyJobsChanged();
    expect(seen).toEqual(["open", "changed"]);
    await vi.advanceTimersByTimeAsync(0);
    notifyJobsChanged();
    expect(seen).toEqual(["open", "changed", "changed"]);
  });

  it("asks for nothing with no signal, and refreshes when the signal returns", async () => {
    online = false;
    begin();
    notifyJobsChanged();
    await vi.advanceTimersByTimeAsync(KEPT_REFRESH_EVERY_MS * 2);
    expect(seen).toEqual([]);
    online = true;
    window.dispatchEvent(new Event("online"));
    expect(seen).toEqual(["online"]);
  });

  it("never runs two at once: one more follows when something changed meanwhile", async () => {
    let release: () => void = () => {};
    const slow = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    begin(slow);
    expect(slow).toHaveBeenCalledTimes(1);
    notifyJobsChanged();
    notifyJobsChanged();
    expect(slow).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(slow).toHaveBeenCalledTimes(2);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(slow).toHaveBeenCalledTimes(2);
  });

  it("keeps going after a refresh fails", async () => {
    const failing = vi.fn(async () => {
      throw new Error("down");
    });
    begin(failing);
    await vi.advanceTimersByTimeAsync(KEPT_REFRESH_EVERY_MS);
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it("stops completely when the app closes", async () => {
    begin();
    stop?.();
    stop = null;
    seen.length = 0;
    notifyJobsChanged();
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(KEPT_REFRESH_EVERY_MS * 3);
    expect(seen).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("which calls change the kept jobs", () => {
  it("starting a job, changing its state and closing it out do", () => {
    expect(changesKeptJobs("POST", "/api/v1/jobs")).toBe(true);
    expect(changesKeptJobs("POST", "/api/v1/jobs/abc/status")).toBe(true);
    expect(changesKeptJobs("POST", "/api/v1/jobs/abc/close-out")).toBe(true);
  });
  it("settling a quote by hand does, because it can approve a change to a job", () => {
    expect(changesKeptJobs("POST", "/api/v1/quotes/abc/close")).toBe(true);
    expect(changesKeptJobs("POST", "/api/v1/quotes/abc/send")).toBe(false);
    expect(changesKeptJobs("POST", "/api/v1/jobs/abc/change-orders")).toBe(false);
  });
  it("nothing else does", () => {
    expect(changesKeptJobs("GET", "/api/v1/jobs")).toBe(false);
    expect(changesKeptJobs("POST", "/api/v1/jobs/abc/deposit")).toBe(false);
    expect(changesKeptJobs("POST", "/api/v1/jobs/abc/expenses")).toBe(false);
    expect(changesKeptJobs("POST", "/api/v1/jobs/abc/time-entries")).toBe(false);
    expect(changesKeptJobs("POST", "/api/v1/quotes")).toBe(false);
  });
});
