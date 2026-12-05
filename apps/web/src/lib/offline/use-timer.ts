"use client";

import { useCallback, useEffect, useState } from "react";
import { onOutboxChange } from "./changes";
import { getTimer } from "./store";
import { discardTimer, startTimer, stopTimer, type RunningTimer, type StoppedTimer } from "./timer";

export interface UseTimer {
  running: RunningTimer | null;
  /** Whole minutes since it started (rounded down for the clock on screen). */
  elapsedMinutes: number;
  /** Rejects with TimerAlreadyRunning if one is running, or OfflineStoreUnavailable. */
  start: (jobId: string, stage: string) => Promise<void>;
  /** Stops it and queues the time. Resolves with what was logged, or null if nothing ran. */
  stop: () => Promise<StoppedTimer | null>;
  discard: () => Promise<void>;
}

const minutesSince = (startedAt: number) =>
  Math.max(0, Math.floor((Date.now() - startedAt) / 60_000));

/** The running timer for a screen. It survives a reload and ticks once a minute. */
export function useTimer({ userId, shopId }: { userId: string; shopId: string }): UseTimer {
  const [running, setRunning] = useState<RunningTimer | null>(null);
  const [elapsedMinutes, setElapsed] = useState(0);

  const load = useCallback(async () => {
    try {
      const t = await getTimer(userId, shopId);
      setRunning(t ? { jobId: t.jobId, stage: t.stage, startedAt: t.startedAt } : null);
      setElapsed(t ? minutesSince(t.startedAt) : 0);
    } catch {
      // The phone would not let us read it; the screen shows no timer.
    }
  }, [userId, shopId]);

  useEffect(() => {
    let alive = true;
    void Promise.resolve().then(() => {
      if (alive) void load();
    });
    const stopListening = onOutboxChange(() => void load());
    return () => {
      alive = false;
      stopListening();
    };
  }, [load]);

  const startedAt = running?.startedAt ?? null;
  useEffect(() => {
    if (startedAt === null) return;
    const tick = () => setElapsed(minutesSince(startedAt));
    const id = setInterval(tick, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [startedAt]);

  const start = useCallback(
    async (jobId: string, stage: string) => {
      await startTimer({ userId, shopId, jobId, stage });
      await load();
    },
    [userId, shopId, load],
  );
  const stop = useCallback(async () => {
    const result = await stopTimer({ userId, shopId });
    await load();
    return result;
  }, [userId, shopId, load]);
  const discard = useCallback(async () => {
    await discardTimer({ userId, shopId });
    await load();
  }, [userId, shopId, load]);

  return { running, elapsedMinutes: running ? elapsedMinutes : 0, start, stop, discard };
}
