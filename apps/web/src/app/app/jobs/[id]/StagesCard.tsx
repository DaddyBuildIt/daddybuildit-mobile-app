"use client";

import { Card, StatusChip } from "@/ui";
import { stageStanding } from "@/lib/jobs";
import { formatMinutes } from "@/lib/quotes";
import type { JobEnv } from "./env";

/** Time so far by stage against the quote, with a plain word when a stage has gone over. */
export function StagesCard({ env }: { env: JobEnv }) {
  const { job, waiting } = env;
  const waitingBy = new Map<string, number>();
  for (const w of waiting) waitingBy.set(w.stage, (waitingBy.get(w.stage) ?? 0) + w.minutes);
  const rows = job.stages.map((s) => {
    const wait = waitingBy.get(s.key) ?? 0;
    return { ...s, wait, logged: s.loggedMinutes + wait };
  });
  // A waiting entry for a stage the job does not list is still counted.
  for (const [stage, wait] of waitingBy) {
    if (!rows.some((r) => r.key === stage)) {
      rows.push({ key: stage, quotedMinutes: 0, loggedMinutes: 0, wait, logged: wait });
    }
  }
  const quotedTotal = rows.reduce((n, r) => n + r.quotedMinutes, 0);
  const loggedTotal = rows.reduce((n, r) => n + r.logged, 0);
  const waitTotal = rows.reduce((n, r) => n + r.wait, 0);
  const total = stageStanding(quotedTotal, loggedTotal);

  return (
    <Card title="Time so far, against the quote">
      <div className="stack">
        <ul className="bb-items" aria-label="Time by stage">
          {rows.map((r) => {
            const standing = stageStanding(r.quotedMinutes, r.logged);
            return (
              <li key={r.key}>
                <div className="bb-item__head">
                  <strong className="bb-break">{r.key}</strong>
                  <span className={`bb-standing--${standing.tone}`}>
                    {r.logged === 0 && r.quotedMinutes === 0 ? "Nothing yet" : standing.text}
                  </span>
                </div>
                <span className="bb-item__detail">
                  Quoted {formatMinutes(r.quotedMinutes)}. Logged {formatMinutes(r.logged)}.
                  {r.wait > 0 ? ` Includes ${formatMinutes(r.wait)} waiting to send.` : ""}
                </span>
              </li>
            );
          })}
        </ul>
        <div className="bb-item__head">
          <strong>All stages</strong>
          <span className={`bb-standing--${total.tone}`}>
            {loggedTotal === 0 && quotedTotal === 0 ? "Nothing yet" : total.text}
          </span>
        </div>
        <span className="bb-item__detail">
          Quoted {formatMinutes(quotedTotal)}. Logged {formatMinutes(loggedTotal)}.
          {waitTotal > 0 ? ` Includes ${formatMinutes(waitTotal)} waiting to send.` : ""}
        </span>
        {waitTotal > 0 ? (
          <StatusChip tone="warn">Some time is still waiting to send</StatusChip>
        ) : null}
      </div>
    </Card>
  );
}
