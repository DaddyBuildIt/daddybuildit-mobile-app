"use client";

import { formatCents } from "@benchbook/engine";
import { Card, Notice, StatusChip } from "@/ui";
import { perHourText } from "@/lib/closeout";
import { overLabel } from "@/lib/facts";
import { formatWithZone } from "@/lib/format-time";
import { CloseoutNumbers } from "./CloseoutNumbers";
import type { JobEnv } from "./env";

/**
 * A closed job's close-out, read from what was stored when it closed. It is
 * not worked out again, and nothing on it can be changed.
 */
export function ClosedCard({ env }: { env: JobEnv }) {
  const { job, timeZone } = env;
  const closeout = job.closeout;
  if (job.status !== "closed") return null;
  if (!closeout) {
    return (
      <div id="closed-card" tabIndex={-1} role="group" aria-label="This job is closed">
        <Card title="This job is closed">
          <p>It takes no more changes.</p>
        </Card>
      </div>
    );
  }
  const snapshot = closeout.snapshot;
  return (
    <div id="closed-card" tabIndex={-1} role="group" aria-label="What this job paid">
      <Card title="What this job paid">
        <div className="stack">
          <div>
            <StatusChip tone="neutral">Closed</StatusChip>
          </div>
          <p>
            Closed on {formatWithZone(closeout.closedAt, timeZone)}. This is kept exactly as it was
            when you closed it. Nothing here can be changed.
          </p>
          {overLabel(closeout.overReason) ? (
            <p>
              Why it ran over: <strong>{overLabel(closeout.overReason)}</strong>
            </p>
          ) : null}
          {snapshot ? (
            <CloseoutNumbers numbers={snapshot} label="Close-out" />
          ) : (
            <Notice tone="info">
              This close-out was saved in an older form, so only the totals are shown. The price was{" "}
              {formatCents(closeout.priceCents)}, the real cost was{" "}
              {formatCents(closeout.actualCostCents)}, and each hour paid{" "}
              {perHourText(closeout.profitPerHourCents)}.
            </Notice>
          )}
        </div>
      </Card>
    </div>
  );
}
