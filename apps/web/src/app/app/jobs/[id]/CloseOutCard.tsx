"use client";

import { useState } from "react";
import { Button, Card, Notice } from "@/ui";
import { apiPost } from "@/lib/api-client";
import type { CloseoutView, KindLessons } from "@/lib/closeout";
import { openChange } from "@/lib/change-orders";
import type { JobDetail } from "@/lib/jobs";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";
import { CloseoutNumbers } from "./CloseoutNumbers";
import type { JobEnv } from "./env";

/**
 * The close-out step for a job marked done: a first button that shows the
 * review (quoted against actual, to the cent), then one clear confirm. Closing
 * cannot be undone, so it never happens on the first press. The confirm is
 * held back while time from this phone is still waiting to send or the timer is
 * running on this job, because a closed job takes no more time.
 */
export function CloseOutCard({ env }: { env: JobEnv }) {
  const { job, waiting, timer, setJob, setLessons } = env;
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const key = useIdempotencyKey();

  if (job.status !== "done" || !job.progress) return null;

  const timerHere = timer.running?.jobId === job.id;
  const change = openChange(job.changeOrders);
  const blocked = waiting.length > 0 || timerHere || change !== null;

  async function confirm() {
    setBusy(true);
    setProblem(undefined);
    const res = await apiPost<{ job: JobDetail; closeout: CloseoutView; lessons: KindLessons }>(
      `/api/v1/jobs/${job.id}/close-out`,
      {},
      { idempotencyKey: key.keyFor({ job: job.id }) },
    );
    setBusy(false);
    if (!res.ok) return setProblem(res.error.message);
    key.done();
    setLessons(res.data.lessons);
    setJob(res.data.job);
  }

  return (
    <Card title="Close out this job">
      <div className="stack">
        {problem ? <Notice tone="error">{problem}</Notice> : null}
        {!reviewing ? (
          <>
            <p>
              The work is done. Closing out shows what this job really paid, set against your quote.
              You look it over first.
            </p>
            <div className="bb-actions">
              <Button onClick={() => setReviewing(true)}>Close out this job</Button>
            </div>
          </>
        ) : (
          <>
            <h3>Look this over first</h3>
            <CloseoutNumbers numbers={job.progress} label="Review" />
            {waiting.length > 0 ? (
              <Notice tone="warning">
                Some time is still waiting to send from this phone. Wait until it is sent, then
                close out. A closed job takes no more time.
              </Notice>
            ) : null}
            {timerHere ? (
              <Notice tone="warning">
                The timer is still running on this job. Stop it and let the time send first.
              </Notice>
            ) : null}
            {change ? (
              <Notice tone="warning">
                {change.state === "draft"
                  ? "This job has a change you have not sent. Send it or drop it before you close out."
                  : "A change to this job is waiting on your customer. Wait for their answer, or drop the change, before you close out."}
              </Notice>
            ) : null}
            <Notice tone="warning">
              Closing out cannot be undone. After this, no time, expenses or deposit can change on
              this job.
            </Notice>
            <div className="bb-actions">
              <Button loading={busy} disabled={blocked} onClick={() => void confirm()}>
                Yes, close out this job
              </Button>
              <Button variant="secondary" onClick={() => setReviewing(false)}>
                Not yet
              </Button>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}
