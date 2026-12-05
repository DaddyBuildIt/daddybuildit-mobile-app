"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Notice, TextInput } from "@/ui";
import { apiDelete, apiPost } from "@/lib/api-client";
import {
  multiplierText,
  readMultiplier,
  skippedText,
  suggestionSentence,
  tooFewText,
  type KindLessons,
  type SuggestionView,
} from "@/lib/closeout";

/** A stage name made safe to use inside an element id. */
const slug = (stage: string) => stage.replace(/[^A-Za-z0-9]+/g, "-");

type Action = { action: "accept" } | { action: "edit"; multiplier: number } | { action: "dismiss" };

/**
 * What closed jobs of one kind of work taught: the undecided suggestions with
 * the jobs behind them and three actions each, what the engine left out or
 * could not judge yet, and the multipliers now in use with a way to remove
 * each. A suggestion only saves a number for the kind of work. It never changes
 * a price or a quote: the maker chooses to use it on each new quote.
 */
export function LessonsPanel({
  lessons,
  onChange,
  noKindText,
}: {
  lessons: KindLessons;
  onChange: (next: KindLessons) => void;
  /** Said when the quote had no kind of work. */
  noKindText?: string;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string>();
  const [editing, setEditing] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [typedProblem, setTypedProblem] = useState<string>();
  const [removing, setRemoving] = useState<string | null>(null);
  // What was just done, said in a polite status that also takes focus: the button
  // that was pressed is gone by then, so focus would otherwise fall to the top of the page.
  const [said, setSaid] = useState<string>();
  const statusLine = useRef<HTMLDivElement>(null);
  // Where focus goes when a step opens or closes: the id of the control to land on.
  const [landOn, setLandOn] = useState<string>();
  useEffect(() => {
    if (landOn) document.getElementById(landOn)?.focus();
  }, [landOn]);
  useEffect(() => {
    if (said) statusLine.current?.focus();
  }, [said]);

  if (!lessons.kind) {
    return (
      <p>
        {noKindText ??
          "This quote had no kind of work, so there is nothing to learn from it. Pick a kind of work when you quote, and jobs of that kind will teach your next quote."}
      </p>
    );
  }
  const kind = lessons.kind;

  async function decide(s: SuggestionView, body: Action) {
    setBusy(s.id);
    setProblem(undefined);
    const res = await apiPost<{ lessons: KindLessons }>(`/api/v1/suggestions/${s.id}/decide`, body);
    setBusy(null);
    if (!res.ok) return setProblem(res.error.message);
    setEditing(null);
    setSaid(
      body.action === "dismiss"
        ? `Dismissed the suggestion for ${s.stage}.`
        : `Saved the number for ${s.stage}.`,
    );
    onChange(res.data.lessons);
  }

  function startEdit(s: SuggestionView) {
    setEditing(s.id);
    setLandOn(`edit-${s.id}`);
    setTyped(multiplierText(s.multiplier));
    setTypedProblem(undefined);
  }

  async function saveEdit(s: SuggestionView) {
    const read = readMultiplier(typed);
    if (read.error) return setTypedProblem(read.error);
    await decide(s, { action: "edit", multiplier: read.value! });
  }

  async function remove(stage: string) {
    setBusy(`remove:${stage}`);
    setProblem(undefined);
    const res = await apiDelete<{ lessons: KindLessons }>(
      `/api/v1/job-types/${kind.id}/multipliers?stage=${encodeURIComponent(stage)}`,
    );
    setBusy(null);
    setRemoving(null);
    if (!res.ok) return setProblem(res.error.message);
    setSaid(`Removed ${stage}.`);
    onChange(res.data.lessons);
  }

  const notes = lessons.notes;
  const noteLines: string[] = [];
  if (notes) {
    for (const t of notes.tooFew) noteLines.push(tooFewText(t.stage, t.jobCount, notes.minJobs));
    for (const s of notes.skipped) {
      noteLines.push(
        skippedText(
          s.stage,
          s.jobs.map((j) => j.title),
        ),
      );
    }
  }

  return (
    <div className="stack">
      <div ref={statusLine} role="status" tabIndex={-1}>
        {said ? <p>{said}</p> : null}
      </div>
      {problem ? <Notice tone="error">{problem}</Notice> : null}

      {lessons.offers.length > 0 ? (
        <>
          <p>
            Saving a number only keeps it for {kind.name}. It never changes a price or a quote. You
            choose to use it on each new quote.
          </p>
          <ul className="bb-items" aria-label={`Suggestions for ${kind.name}`}>
            {lessons.offers.map((s) => (
              <li key={s.id}>
                <strong className="bb-break">
                  {suggestionSentence(s.stage, s.multiplier, s.jobs.length)}
                </strong>
                {s.inUse !== null ? (
                  <span className="bb-item__detail">
                    Now in use for {s.stage}: {multiplierText(s.inUse)}.
                  </span>
                ) : null}
                <span className="bb-item__detail">
                  From these jobs:{" "}
                  {s.jobs
                    .map((j) =>
                      j.ratio === null ? j.title : `${j.title} (${multiplierText(j.ratio)} times)`,
                    )
                    .join(", ")}
                  .
                </span>
                {editing === s.id ? (
                  <div className="stack">
                    <TextInput
                      id={`edit-${s.id}`}
                      label={`Number to use for ${s.stage}`}
                      help="For example 1.2 means 20 percent more time."
                      inputMode="decimal"
                      value={typed}
                      error={typedProblem}
                      onValueChange={(v) => {
                        setTyped(v);
                        setTypedProblem(undefined);
                      }}
                    />
                    <div className="bb-actions">
                      <Button loading={busy === s.id} onClick={() => void saveEdit(s)}>
                        Save this number
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setEditing(null);
                          setLandOn(`change-${s.id}`);
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="bb-actions">
                    <Button
                      aria-label={`Accept ${s.stage}`}
                      loading={busy === s.id}
                      onClick={() => void decide(s, { action: "accept" })}
                    >
                      Accept
                    </Button>
                    <Button
                      variant="secondary"
                      id={`change-${s.id}`}
                      aria-label={`Change the number for ${s.stage}`}
                      onClick={() => startEdit(s)}
                    >
                      Change the number
                    </Button>
                    <Button
                      variant="quiet"
                      aria-label={`Dismiss ${s.stage}`}
                      onClick={() => void decide(s, { action: "dismiss" })}
                    >
                      Dismiss
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>No suggestion to make for {kind.name} right now.</p>
      )}

      {noteLines.length > 0 ? (
        <div className="stack">
          <h3>What could not be judged</h3>
          <ul className="bb-bullets" aria-label={`Not judged for ${kind.name}`}>
            {noteLines.map((line) => (
              <li key={line} className="bb-break">
                {line}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {lessons.multipliers.length > 0 ? (
        <div className="stack">
          <h3>In use for {kind.name}</h3>
          <ul className="bb-items" aria-label={`Multipliers in use for ${kind.name}`}>
            {lessons.multipliers.map((m) => (
              <li key={m.stage}>
                <div className="bb-item__head">
                  <strong className="bb-break">{m.stage}</strong>
                  <span className="bb-item__amount">x {multiplierText(m.multiplier)}</span>
                </div>
                {removing === m.stage ? (
                  <div className="stack">
                    <Notice tone="warning">
                      Take {m.stage} off {kind.name}? Your next quotes will not offer it.
                    </Notice>
                    <div className="bb-actions">
                      <Button
                        variant="danger"
                        loading={busy === `remove:${m.stage}`}
                        onClick={() => void remove(m.stage)}
                      >
                        Yes, remove it
                      </Button>
                      <Button
                        id={`keep-${slug(kind.id + m.stage)}`}
                        variant="secondary"
                        onClick={() => {
                          setRemoving(null);
                          setLandOn(`remove-${slug(kind.id + m.stage)}`);
                        }}
                      >
                        Keep it
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="bb-actions">
                    <Button
                      variant="quiet"
                      id={`remove-${slug(kind.id + m.stage)}`}
                      aria-label={`Remove ${m.stage}`}
                      onClick={() => {
                        setRemoving(m.stage);
                        setLandOn(`keep-${slug(kind.id + m.stage)}`);
                      }}
                    >
                      Remove
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
