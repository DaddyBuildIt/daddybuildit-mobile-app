"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Card, Notice } from "@/ui";
import { apiPost } from "@/lib/api-client";
import type { CloseoutView, KindLessons } from "@/lib/closeout";
import { openChange } from "@/lib/change-orders";
import type { JobDetail } from "@/lib/jobs";
import { OVER_OPTIONS } from "@/lib/facts";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";
import { FactPick } from "../../FactPick";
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
  // Why it ran over: optional, "" when nothing is chosen.
  const [overReason, setOverReason] = useState("");
  const key = useIdempotencyKey();
  // The button that opens the review goes away, so the review's heading takes focus.
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (reviewing) heading.current?.focus();
    else document.getElementById("close-out-start")?.focus();
  }, [reviewing]);

  // The card you were in is gone once the job is closed: move to the closed job's card.
  const closedHere = useRef(false);
  useEffect(() => {
    if (job.status === "closed" && closedHere.current) {
      closedHere.current = false;
      document.getElementById("closed-card")?.focus();
    }
  }, [job.status]);

  if (job.status !== "done" || !job.progress) return null;

  const timerHere = timer.running?.jobId === job.id;
  const change = openChange(job.changeOrders);
  // The same two figures the review shows: all stages together, logged against quoted.
  const ranOver =
    job.progress.closeout.totalActualMinutes > job.progress.closeout.totalQuotedMinutes;
  const blocked = waiting.length > 0 || timerHere || change !== null;

  async function confirm() {
    setBusy(true);
    setProblem(undefined);
    const res = await apiPost<{ job: JobDetail; closeout: CloseoutView; lessons: KindLessons }>(
      `/api/v1/jobs/${job.id}/close-out`,
      ranOver && overReason !== "" ? { overReason } : {},
      { idempotencyKey: key.keyFor({ job: job.id, overReason: ranOver ? overReason : "" }) },
    );
    setBusy(false);
    if (!res.ok) return setProblem(res.error.message);
    key.done();
    setLessons(res.data.lessons);
    setJob(res.data.job);
    closedHere.current = true;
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
              <Button id="close-out-start" onClick={() => setReviewing(true)}>
                Close out this job
              </Button>
            </div>
          </>
        ) : (
          <>
            <h3 ref={heading} tabIndex={-1}>
              Look this over first
            </h3>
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
            {ranOver ? (
              <FactPick
                legend="Why did it run over?"
                name="overReason"
                options={OVER_OPTIONS}
                value={overReason}
                onChange={setOverReason}
                disabled={busy}
              />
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
