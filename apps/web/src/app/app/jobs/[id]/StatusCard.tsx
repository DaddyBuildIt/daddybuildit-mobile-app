"use client";

import { useState } from "react";
import { Button, Card, Notice } from "@/ui";
import { apiPost } from "@/lib/api-client";
import type { JobDetail, SettableJobStatus } from "@/lib/jobs";
import type { JobEnv } from "./env";

/** Marking the work done, taking a job back to work, and cancelling it (behind a question). */
export function StatusCard({ env }: { env: JobEnv }) {
  const { job, setJob } = env;
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<SettableJobStatus | null>(null);
  const [problem, setProblem] = useState<string>();

  async function change(status: SettableJobStatus) {
    setBusy(status);
    setProblem(undefined);
    const res = await apiPost<{ job: JobDetail }>(`/api/v1/jobs/${job.id}/status`, { status });
    setBusy(null);
    setAsking(false);
    if (!res.ok) return setProblem(res.error.message);
    setJob(res.data.job);
  }

  if (job.status === "closed") {
    return (
      <Card title="This job is closed">
        <p>It takes no more changes.</p>
      </Card>
    );
  }
  if (job.status === "cancelled") {
    return (
      <Card title="This job was cancelled">
        <p>It takes no more time or expenses.</p>
      </Card>
    );
  }

  return (
    <>
      {job.status === "done" ? (
        <Card title="Next: close out this job">
          <p>
            Closing out shows what this job really paid, set against your quote. It is coming soon.
            For now, the work is marked done. There is nothing to press yet.
          </p>
        </Card>
      ) : null}
      <Card title="The state of this job">
        <div className="stack">
          {problem ? <Notice tone="error">{problem}</Notice> : null}
          {asking ? (
            <div className="stack">
              <Notice tone="warning">
                Cancel this job? It takes no more time or expenses, and it cannot be undone. What
                you logged stays on the page.
              </Notice>
              <div className="bb-actions">
                <Button
                  variant="danger"
                  loading={busy === "cancelled"}
                  onClick={() => void change("cancelled")}
                >
                  Yes, cancel this job
                </Button>
                <Button variant="secondary" onClick={() => setAsking(false)}>
                  Keep this job
                </Button>
              </div>
            </div>
          ) : (
            <div className="bb-actions">
              {job.status === "done" ? (
                <Button
                  variant="secondary"
                  loading={busy === "in_progress"}
                  onClick={() => void change("in_progress")}
                >
                  Back to in progress
                </Button>
              ) : (
                <Button loading={busy === "done"} onClick={() => void change("done")}>
                  The work is done
                </Button>
              )}
              <Button variant="quiet" onClick={() => setAsking(true)}>
                Cancel this job
              </Button>
            </div>
          )}
        </div>
      </Card>
    </>
  );
}
