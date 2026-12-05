"use client";

import { formatCents } from "@benchbook/engine";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Card, Notice, Rows, StatusChip, SyncNote, type ChipTone } from "@/ui";
import { apiGet } from "@/lib/api-client";
import type { KindLessons } from "@/lib/closeout";
import { JOB_STATUS_LABEL, type JobDetail, type JobStatus } from "@/lib/jobs";
import { useOutbox } from "@/lib/offline/use-outbox";
import { useTimer } from "@/lib/offline/use-timer";
import { formatMinutes } from "@/lib/quotes";
import { LessonsPanel } from "../../LessonsPanel";
import { AddTimeCard } from "./AddTimeCard";
import { ChangeCard } from "./ChangeCard";
import { CloseOutCard } from "./CloseOutCard";
import { ClosedCard } from "./ClosedCard";
import { DepositCard } from "./DepositCard";
import type { JobEnv } from "./env";
import { EntriesCard } from "./EntriesCard";
import { ExpensesCard } from "./ExpensesCard";
import { ProgressCard } from "./ProgressCard";
import { StagesCard } from "./StagesCard";
import { StatusCard } from "./StatusCard";
import { TimerCard } from "./TimerCard";
import { useWaitingEntries } from "./useWaiting";

const TONE: Record<JobStatus, ChipTone> = {
  open: "neutral",
  in_progress: "info",
  done: "good",
  closed: "neutral",
  cancelled: "neutral",
};

/**
 * The job screen. The server sends the job; this keeps it on the screen and
 * asks for it again after a change. Time goes through the on-phone outbox
 * (src/lib/offline), so starting and stopping the timer and adding time work
 * with no signal while the page is open.
 */
export function JobScreen({
  initial,
  initialLessons,
  userId,
  shopId,
  timeZone,
}: {
  initial: JobDetail;
  initialLessons: KindLessons | null;
  userId: string;
  shopId: string;
  timeZone: string;
}) {
  const [job, setJob] = useState(initial);
  const [lessons, setLessons] = useState(initialLessons);
  const [problem, setProblem] = useState<string>();
  const timer = useTimer({ userId, shopId });
  const outbox = useOutbox({ userId, shopId });
  const waiting = useWaitingEntries({
    userId,
    shopId,
    jobId: job.id,
    refreshKey: outbox.waiting,
  });

  const reload = useCallback(async () => {
    const res = await apiGet<{ job: JobDetail }>(`/api/v1/jobs/${initial.id}`);
    // Offline, the page keeps what it has: the waiting entries are shown from the phone.
    if (res.ok) {
      setJob(res.data.job);
      setProblem(undefined);
    } else if (res.status !== 0) setProblem(res.error.message);
  }, [initial.id]);

  // When the outbox finishes sending, ask for the job again so the entries show.
  const wasSending = useRef(false);
  useEffect(() => {
    if (wasSending.current && !outbox.sending) void reload();
    wasSending.current = outbox.sending;
  }, [outbox.sending, reload]);

  const workable = job.status !== "closed" && job.status !== "cancelled";
  const env: JobEnv = {
    job,
    userId,
    shopId,
    timeZone,
    workable,
    reload,
    setJob,
    lessons,
    setLessons,
    timer,
    outbox,
    waiting,
  };
  const waitingMinutes = waiting.reduce((n, w) => n + w.minutes, 0);

  return (
    <>
      {problem ? <Notice tone="error">{problem}</Notice> : null}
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

      {workable ? <TimerCard env={env} /> : null}
      {workable ? <AddTimeCard env={env} /> : null}
      {!workable ? (
        <Notice tone="info">
          {job.status === "closed"
            ? "This job is closed, so no more time or expenses can be added."
            : "This job was cancelled, so no more time or expenses can be added."}
        </Notice>
      ) : null}

      <Card title="This job">
        <div className="stack">
          <div>
            <StatusChip tone={TONE[job.status]}>{JOB_STATUS_LABEL[job.status]}</StatusChip>
          </div>
          <Rows
            rows={[
              { label: "Price", value: formatCents(job.priceCents) },
              {
                label: "Time logged",
                value: `${formatMinutes(job.totals.loggedMinutes + waitingMinutes)} of ${formatMinutes(job.totals.quotedMinutes)} quoted`,
              },
              { label: "Materials spent", value: formatCents(job.totals.materialsCents) },
              { label: "Extras spent", value: formatCents(job.totals.extrasCents) },
            ]}
          />
          <p>
            <Link href={`/app/quotes/${job.quoteId}`}>See the quote</Link>
          </p>
        </div>
      </Card>

      <ProgressCard env={env} />
      <ClosedCard env={env} />
      {job.status === "closed" && lessons ? (
        <Card title="What this job taught you">
          <LessonsPanel lessons={lessons} onChange={setLessons} />
        </Card>
      ) : null}
      {job.status === "closed" ? null : <StagesCard env={env} />}
      <EntriesCard env={env} />
      <ExpensesCard env={env} />
      <DepositCard env={env} />
      <ChangeCard env={env} />
      <CloseOutCard env={env} />
      <StatusCard env={env} />
    </>
  );
}
