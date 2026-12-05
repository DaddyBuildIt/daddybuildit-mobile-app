"use client";

import { useEffect, useState } from "react";
import { Button, Card, Notice, SyncNote } from "@/ui";
import { apiGet } from "@/lib/api-client";
import { OfflineStoreUnavailable } from "@/lib/offline/store";
import { useOutbox } from "@/lib/offline/use-outbox";
import { useTimer } from "@/lib/offline/use-timer";
import { formatMinutes } from "@/lib/quotes";

/**
 * At the top of Today: the running timer, with Stop, and what is waiting to be
 * sent from this phone. It shows nothing when no timer runs and nothing waits.
 * It also sends anything waiting when Today opens.
 */
export function TodayTimer({
  userId,
  shopId,
  titles,
}: {
  userId: string;
  shopId: string;
  /** Titles of the jobs Today already knows, so the card needs no round trip. */
  titles: Record<string, string>;
}) {
  const timer = useTimer({ userId, shopId });
  const outbox = useOutbox({ userId, shopId });
  const [fetched, setFetched] = useState<{ id: string; title: string } | null>(null);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const running = timer.running;
  const known = running ? titles[running.jobId] : undefined;

  useEffect(() => {
    if (!running || known) return;
    let alive = true;
    void apiGet<{ job: { title: string } }>(`/api/v1/jobs/${running.jobId}`).then((res) => {
      if (alive && res.ok) setFetched({ id: running.jobId, title: res.data.job.title });
    });
    return () => {
      alive = false;
    };
  }, [running, known]);

  const title =
    known ?? (fetched && running && fetched.id === running.jobId ? fetched.title : "a job");

  async function stop() {
    setBusy(true);
    setProblem(undefined);
    try {
      await timer.stop();
    } catch (error) {
      setProblem(
        error instanceof OfflineStoreUnavailable
          ? error.message
          : "The timer would not stop. Try again.",
      );
    }
    setBusy(false);
  }

  return (
    <>
      {running ? (
        <Card dark title="Timer running">
          <div className="stack">
            {problem ? <Notice tone="error">{problem}</Notice> : null}
            <p>
              Timer running: <strong className="bb-break">{running.stage}</strong> on{" "}
              <strong className="bb-break">{title}</strong>, {formatMinutes(timer.elapsedMinutes)}
            </p>
            <Button loading={busy} onClick={() => void stop()}>
              Stop
            </Button>
          </div>
        </Card>
      ) : null}
      <SyncNote
        waiting={outbox.waiting}
        refused={outbox.refused.map((i) => ({
          id: i.id,
          message: i.refusal?.message ?? "The server would not take this entry.",
        }))}
        online={outbox.online}
        storeAvailable={outbox.storeAvailable}
        onRemove={(id) => void outbox.dismissRefused(id)}
      />
    </>
  );
}
