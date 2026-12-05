"use client";

import { useState } from "react";
import { Button, Card, Notice, TextArea } from "@/ui";
import { MAX_ENTRY_MINUTES } from "@/lib/jobs";
import { addManualEntry } from "@/lib/offline/timer";
import { OfflineStoreUnavailable } from "@/lib/offline/store";
import { formatMinutes } from "@/lib/quotes";
import { readTime } from "@/lib/quote-form";
import type { JobEnv } from "./env";
import { TimeFields } from "./TimeFields";

/** Time typed in by hand. It goes through the same outbox as the timer. */
export function AddTimeCard({ env }: { env: JobEnv }) {
  const { job, userId, shopId, outbox } = env;
  const keys = job.stages.map((s) => s.key);
  const [chosen, setChosen] = useState(keys[0] ?? "");
  const stage = keys.includes(chosen) ? chosen : (keys[0] ?? "");
  const [hours, setHours] = useState("");
  const [minutes, setMinutes] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<{ hours?: string; minutes?: string }>({});
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function add() {
    setProblem(undefined);
    setSaved(undefined);
    const read = readTime(hours, minutes);
    if (read.hoursError || read.minutesError) {
      setErrors({ hours: read.hoursError, minutes: read.minutesError });
      return;
    }
    const total = read.total ?? 0;
    if (total < 1) {
      setErrors({ minutes: "Type some time, at least 1 minute." });
      return;
    }
    if (total > MAX_ENTRY_MINUTES) {
      setErrors({ hours: "One entry holds at most 7 days (168 hours). Add it in parts." });
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      await addManualEntry({ userId, shopId, jobId: job.id, stage, minutes: total, note });
      setSaved(
        `${formatMinutes(total)} on ${stage} saved on this phone.${
          outbox.online ? "" : " It is sent when there is signal."
        }`,
      );
      setHours("");
      setMinutes("");
      setNote("");
    } catch (error) {
      setProblem(
        error instanceof OfflineStoreUnavailable ? error.message : "That did not save. Try again.",
      );
    }
    setBusy(false);
  }

  return (
    <Card title="Add time by hand">
      <div className="stack">
        {problem ? <Notice tone="error">{problem}</Notice> : null}
        {saved ? <Notice tone="success">{saved}</Notice> : null}
        <TimeFields
          idPrefix="add"
          stages={keys}
          stage={stage}
          onStage={setChosen}
          hours={hours}
          minutes={minutes}
          onHours={setHours}
          onMinutes={setMinutes}
          hoursError={errors.hours}
          minutesError={errors.minutes}
        />
        <TextArea
          label="A note (optional)"
          id="add-note"
          maxLength={1000}
          value={note}
          onValueChange={setNote}
        />
        <Button loading={busy} onClick={() => void add()}>
          Add this time
        </Button>
      </div>
    </Card>
  );
}
