"use client";

import { formatCents } from "@benchbook/engine";
import { Card, Rows, StatusChip, type ChipTone } from "@/ui";
import {
  gapTone,
  jobStanding,
  moneyGapText,
  perHourText,
  standingText,
  type JobStanding,
} from "@/lib/closeout";
import type { JobEnv } from "./env";

const CHIP: Record<JobStanding["state"], { tone: ChipTone; text: string }> = {
  no_time: { tone: "neutral", text: "Nothing logged yet" },
  on_track: { tone: "good", text: "On track" },
  over: { tone: "warn", text: "Over the quote so far" },
};

/**
 * "How the job is going": the quote against what has happened so far, in plain
 * words. Time by stage is in the card below; this one adds materials and
 * extras, what each hour has paid so far, and one sentence on whether the job
 * is on track. All numbers come from the engine through the job's `progress`.
 */
export function ProgressCard({ env }: { env: JobEnv }) {
  const { job, waiting } = env;
  const p = job.progress;
  if (!p) return null;
  const spent = p.actualCostCents > 0;
  const standing = jobStanding(p, spent);
  const chip = CHIP[standing.state];
  const check = p.check;
  const done = job.status === "done";

  return (
    <Card title="How the job is going">
      <div className="stack">
        <div>
          <StatusChip tone={chip.tone}>{chip.text}</StatusChip>
        </div>
        <p>{standingText(standing)}</p>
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
