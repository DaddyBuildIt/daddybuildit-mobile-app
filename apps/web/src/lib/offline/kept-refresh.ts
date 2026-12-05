import { onJobsChanged } from "./changes";

/**
 * When the list of jobs kept on the phone is refreshed while the app is open.
 * No React and no direct timers in the callers, so a fake clock can test it.
 *
 *   open            once, when the app opens
 *   online          the signal came back (always)
 *   visible         the app came to the front (not more than every 30 seconds)
 *   jobs changed    a job was started or its state changed (always, at once)
 *   every 5 minutes only while the app is open AND in front. When it is hidden
 *                   the timer is stopped, not just ignored, so nothing runs.
 *
 * Nothing is asked for with no signal. A refresh that is still running is not
 * started twice: one more follows it if something new happened meanwhile.
 */

export const KEPT_REFRESH_EVERY_MS = 5 * 60 * 1000;
export const KEPT_MIN_GAP_MS = 30 * 1000;

export type KeptRefreshReason = "open" | "online" | "visible" | "changed" | "tick";

export function startKeptRefresh(
  run: (reason: KeptRefreshReason) => Promise<unknown> | void,
): () => void {
  let last = Number.NEGATIVE_INFINITY;
  let ticker: ReturnType<typeof setInterval> | null = null;
  let running = false;
  let again: KeptRefreshReason | null = null;
  let stopped = false;

  const isVisible = () => typeof document === "undefined" || document.visibilityState !== "hidden";
  const isOnline = () => typeof navigator === "undefined" || navigator.onLine !== false;

  const go = async (reason: KeptRefreshReason) => {
    if (stopped || !isOnline()) return;
    const urgent = reason === "online" || reason === "changed";
    if (!urgent && Date.now() - last < KEPT_MIN_GAP_MS) return;
    if (running) {
      again = urgent || again === null ? reason : again;
      return;
    }
    running = true;
    last = Date.now();
    try {
      await run(reason);
    } catch {
      // A refresh never throws into the page; the next trigger tries again.
    } finally {
      running = false;
      const next = again;
      again = null;
      if (next && !stopped) void go(next);
    }
  };

  const stopTicker = () => {
    if (ticker !== null) clearInterval(ticker);
    ticker = null;
  };
  const startTicker = () => {
    if (ticker === null && !stopped)
      ticker = setInterval(() => void go("tick"), KEPT_REFRESH_EVERY_MS);
  };

  const onOnline = () => void go("online");
  const onVisibility = () => {
    if (isVisible()) {
      startTicker();
      void go("visible");
    } else {
      stopTicker();
    }
  };
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onVisibility);
  const stopListening = onJobsChanged(() => void go("changed"));
  if (isVisible()) startTicker();
  void go("open");

  return () => {
    stopped = true;
    stopTicker();
    stopListening();
    window.removeEventListener("online", onOnline);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
