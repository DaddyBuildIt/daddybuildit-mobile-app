"use client";

import { useCallback, useEffect, useState } from "react";
import { onOutboxChange } from "@/lib/offline/changes";
import { listItems } from "@/lib/offline/store";
import { timeEntriesPath } from "@/lib/offline/timer";
import type { WaitingEntry } from "./env";

/**
 * The time entries for this job that are saved on the phone and not sent yet,
 * oldest first. They are shown as waiting and counted in the totals on screen.
 */
export function useWaitingEntries({
  userId,
  shopId,
  jobId,
  refreshKey,
}: {
  userId: string;
  shopId: string;
  jobId: string;
  /** Changes when the outbox changes, to read again. */
  refreshKey: number;
}): WaitingEntry[] {
  const [entries, setEntries] = useState<WaitingEntry[]>([]);

  const read = useCallback(async () => {
    try {
      const items = await listItems({ userId, shopId });
      const path = timeEntriesPath(jobId);
      setEntries(
        items
          .filter((i) => i.state === "waiting" && i.path === path)
          .map((i) => {
            const b = i.body as { stage?: unknown; minutes?: unknown; note?: unknown };
            return {
              id: i.id,
              stage: typeof b.stage === "string" ? b.stage : "",
              minutes: typeof b.minutes === "number" ? b.minutes : 0,
              note: typeof b.note === "string" ? b.note : null,
            };
          }),
      );
    } catch {
      // The phone would not let us read it; nothing is shown as waiting.
    }
  }, [userId, shopId, jobId]);

  useEffect(() => {
    let alive = true;
    void Promise.resolve().then(() => {
      if (alive) void read();
    });
    const stop = onOutboxChange(() => void read());
    return () => {
      alive = false;
      stop();
    };
  }, [read, refreshKey]);

  return entries;
}
