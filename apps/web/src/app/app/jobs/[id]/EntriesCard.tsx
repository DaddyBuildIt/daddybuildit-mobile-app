"use client";

import { useState } from "react";
import { Button, Card, Notice, StatusChip, TextArea } from "@/ui";
import { apiPost } from "@/lib/api-client";
import { MAX_ENTRY_MINUTES, type TimeEntryView } from "@/lib/jobs";
import { formatSavedAt } from "@/lib/format-time";
import { newId } from "@/lib/offline/ids";
import { readTime, splitMinutes } from "@/lib/quote-form";
import { formatMinutes } from "@/lib/quotes";
import type { JobEnv } from "./env";
import { TimeFields } from "./TimeFields";

/** The time entries, newest first, with "Fix this entry". A fixed entry is struck through and marked replaced. */
export function EntriesCard({ env }: { env: JobEnv }) {
  const { job, waiting, timeZone, workable } = env;
  const [fixing, setFixing] = useState<string | null>(null);
  const empty = job.entries.length === 0 && waiting.length === 0;

  return (
    <Card title="Time entries">
      <div className="stack">
        {empty ? (
          <p className="bb-help">No time logged yet. Start the timer or add time by hand.</p>
        ) : null}
        {!empty ? (
          <ul className="bb-items" aria-label="Time entries">
            {[...waiting].reverse().map((w) => (
              <li key={w.id}>
                <div className="bb-item__head">
                  <strong className="bb-break">{w.stage}</strong>
                  <span className="bb-item__amount">{formatMinutes(w.minutes)}</span>
                </div>
                <div>
                  <StatusChip tone="warn">Waiting to send</StatusChip>
                </div>
                <span className="bb-item__detail">
                  Saved on this phone. It is sent when there is signal.
                  {w.note ? ` ${w.note}` : ""}
                </span>
              </li>
            ))}
            {job.entries.map((e) => (
              <li key={e.id}>
                <Entry entry={e} timeZone={timeZone} />
                {workable && e.replacedById === null ? (
                  fixing === e.id ? (
                    <FixForm env={env} entry={e} onClose={() => setFixing(null)} />
                  ) : (
                    <div>
                      <Button variant="secondary" onClick={() => setFixing(e.id)}>
                        Fix this entry
                      </Button>
                    </div>
                  )
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Card>
  );
}

function Entry({ entry: e, timeZone }: { entry: TimeEntryView; timeZone: string }) {
  const replaced = e.replacedById !== null;
  return (
    <>
      <div className="bb-item__head">
        {replaced ? (
          <s className="bb-struck bb-break">
            <strong>{e.stage}</strong>
          </s>
        ) : (
          <strong className="bb-break">{e.stage}</strong>
        )}
        {replaced ? (
          <s className="bb-struck bb-item__amount">{formatMinutes(e.minutes)}</s>
        ) : (
          <span className="bb-item__amount">{formatMinutes(e.minutes)}</span>
        )}
      </div>
      <div>
        {replaced ? <StatusChip tone="neutral">Replaced</StatusChip> : null}
        {!replaced && e.fixesAnother ? (
          <StatusChip tone="info">{e.minutes === 0 ? "Taken out" : "Fixed"}</StatusChip>
        ) : null}
      </div>
      <span className="bb-item__detail">
        {formatSavedAt(e.endedAt ?? e.createdAt, timeZone)},{" "}
        {e.startedAt ? "timer" : "added by hand"}
        {e.note ? `. ${e.note}` : ""}
      </span>
    </>
  );
}

function FixForm({
  env,
  entry,
  onClose,
}: {
  env: JobEnv;
  entry: TimeEntryView;
  onClose: () => void;
}) {
  const { job, reload } = env;
  const start = splitMinutes(entry.minutes);
  const keys = job.stages.map((s) => s.key);
  const [stage, setStage] = useState(entry.stage);
  const [hours, setHours] = useState(String(start.hours));
  const [minutes, setMinutes] = useState(String(start.minutes));
  const [note, setNote] = useState(entry.note ?? "");
  const [errors, setErrors] = useState<{ hours?: string; minutes?: string }>({});
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState<"save" | "out" | null>(null);
  // One id for this fix, so pressing again after losing signal never makes two.
  const [clientId] = useState(newId);

  async function send(total: number, why: "save" | "out") {
    setBusy(why);
    setProblem(undefined);
    const body = { clientId, stage, minutes: total, ...(note.trim() ? { note: note.trim() } : {}) };
    const res = await apiPost(`/api/v1/jobs/${job.id}/time-entries/${entry.id}/replace`, body, {
      idempotencyKey: clientId,
    });
    if (!res.ok) {
      setBusy(null);
      setProblem(res.error.message);
      return;
    }
    await reload();
    setBusy(null);
    onClose();
  }

  function save() {
    const read = readTime(hours, minutes);
    if (read.hoursError || read.minutesError) {
      setErrors({ hours: read.hoursError, minutes: read.minutesError });
      return;
    }
    const total = read.total ?? 0;
    if (total < 1) {
      setErrors({
        minutes: "Type some time, at least 1 minute. To remove the entry, use the other button.",
      });
      return;
    }
    if (total > MAX_ENTRY_MINUTES) {
      setErrors({ hours: "One entry holds at most 7 days (168 hours)." });
      return;
    }
    setErrors({});
    void send(total, "save");
  }

  return (
    <div className="stack">
      <p className="bb-help">
        The old entry stays on the list, struck through, so there is a record. The fix takes its
        place.
      </p>
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      <TimeFields
        idPrefix={`fix-${entry.id}`}
        stages={keys}
        stage={stage}
        onStage={setStage}
        hours={hours}
        minutes={minutes}
        onHours={setHours}
        onMinutes={setMinutes}
        hoursError={errors.hours}
        minutesError={errors.minutes}
      />
      <TextArea
        label="A note (optional)"
        id={`fix-${entry.id}-note`}
        maxLength={1000}
        value={note}
        onValueChange={setNote}
      />
      <div className="bb-actions">
        <Button loading={busy === "save"} onClick={save}>
          Save the fix
        </Button>
        <Button variant="secondary" loading={busy === "out"} onClick={() => void send(0, "out")}>
          Take this entry out
        </Button>
        <Button variant="quiet" onClick={onClose}>
          Never mind
        </Button>
      </div>
    </div>
  );
}
