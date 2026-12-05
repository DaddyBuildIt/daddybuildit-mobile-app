"use client";

import { formatCents } from "@benchbook/engine";
import { Card, Rows, StatusChip, type ChipTone } from "@/ui";
import {
  gapTone,
  jobStanding,
  nearStageText,
  moneyGapText,
  perHourText,
  standingText,
  type JobStanding,
} from "@/lib/closeout";
import { openChange } from "@/lib/change-orders";
import { formatDay } from "@/lib/format-time";
import type { JobEnv } from "./env";

const CHIP: Record<JobStanding["state"], { tone: ChipTone; text: string }> = {
  no_time: { tone: "neutral", text: "Nothing logged yet" },
  on_track: { tone: "good", text: "On track" },
  close: { tone: "warn", text: "Close to the quoted time" },
  over: { tone: "warn", text: "Over the quote so far" },
};

/**
 * "How the job is going": the quote against what has happened so far, in plain
 * words. Time by stage is in the card below; this one adds materials and
 * extras, what each hour has paid so far, and one sentence on whether the job
 * is on track. All numbers come from the engine through the job's `progress`.
 *
 * When a change to the job was approved, the numbers are against the changed
 * quote, and a note says so. While a change is waiting, they stay against the
 * version the job has, and a note says that too.
 */
export function ProgressCard({ env }: { env: JobEnv }) {
  const { job, waiting } = env;
  const p = job.progress;
  if (!p) return null;
  const spent = p.actualCostCents > 0;
  const running = job.status === "open" || job.status === "in_progress";
  const standing = jobStanding(p, spent, running);
  const chip = CHIP[standing.state];
  const check = p.check;
  const done = job.status === "done";
  const waitingChange = openChange(job.changeOrders);
  const changedBy = job.changeOrders.find(
    (c) => c.state === "approved" && c.versionNo === job.versionNo,
  );

  return (
    <Card title="How the job is going">
      <div className="stack">
        <div>
          <StatusChip tone={chip.tone}>{chip.text}</StatusChip>
        </div>
        <p>{standingText(standing)}</p>
        {"near" in standing && standing.near
          ? standing.near.map((n) => <p key={n.stage}>{nearStageText(n)}</p>)
          : null}
        {changedBy ? (
          <p className="bb-help">
            Measured against the changed quote (version {job.versionNo}), approved
            {changedBy.decidedAt ? ` ${formatDay(changedBy.decidedAt, env.timeZone)}` : ""}.
          </p>
        ) : null}
        {waitingChange ? (
          <p className="bb-help">
            A change is waiting. Until your customer approves it, this is measured against version{" "}
            {job.versionNo} of the quote.
          </p>
        ) : null}
        <ul className="bb-items" aria-label="Materials and extras so far">
          {[
            [
              "Materials",
              p.quotedMaterialsCents,
              p.actualMaterialsCents,
              p.closeout.materialsGapCents,
            ],
            ["Extras", p.quotedExtrasCents, p.actualExtrasCents, p.closeout.extrasGapCents],
          ].map(([name, quoted, actual, gap]) => (
            <li key={name as string}>
              <div className="bb-item__head">
                <strong>{name}</strong>
                <span className={`bb-standing--${gapTone(gap as number)}`}>
                  {moneyGapText(gap as number)}
                </span>
              </div>
              <span className="bb-item__detail">
                Quoted {formatCents(quoted as number)}. Spent {formatCents(actual as number)}.
              </span>
            </li>
          ))}
        </ul>
        {check ? (
          <>
            <Rows
              rows={[
                {
                  label: "Each hour has paid so far",
                  value: perHourText(check.leftOverPerHourCents),
                },
                ...(check.wantedPayPerHourCents !== null
                  ? [{ label: "Pay you wanted", value: perHourText(check.wantedPayPerHourCents) }]
                  : []),
              ]}
            />
            <p className="bb-help">
              That is after your materials and extras
              {check.overheadPerHourCents > 0 ? " and your shop overhead" : ""}.
              {done
                ? ""
                : " It looks better than it will be until all the time is logged, so treat it as a first look."}
            </p>
          </>
        ) : (
          <p className="bb-help">Once some time is logged, this shows what each hour is paying.</p>
        )}
        {waiting.length > 0 ? (
          <p className="bb-help">Time waiting to send from this phone is not counted here yet.</p>
        ) : null}
      </div>
    </Card>
  );
}
