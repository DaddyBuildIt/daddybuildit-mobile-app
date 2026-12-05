"use client";

import { useState, type FormEvent } from "react";
import { Button, Notice, ReorderList, Sheet, TextInput } from "@/ui";
import { apiPatch, apiPost } from "@/lib/api-client";
import {
  DEFAULT_STAGES,
  nameProblem,
  stageProblems,
  STAGES_MAX,
  tooManyStages,
  type JobTypeView,
} from "@/lib/kinds";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";

type Row = { id: number; text: string; fresh?: boolean };

let nextRowId = 1;
const rowsFrom = (stages: string[]): Row[] => stages.map((text) => ({ id: nextRowId++, text }));

/** The form in the sheet: a kind's name and its stages, in order. `kind` is null for a new one. */
export function KindEditor({
  kind,
  onSaved,
  onClose,
}: {
  kind: JobTypeView | null;
  onSaved: (kind: JobTypeView, message: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(kind?.name ?? "");
  const [rows, setRows] = useState<Row[]>(() => rowsFrom(kind ? kind.stages : DEFAULT_STAGES));
  const [attempted, setAttempted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const key = useIdempotencyKey();

  const texts = rows.map((r) => r.text);
  const nameError = serverErrors.name ?? (attempted ? nameProblem(name) : undefined);
  const stageErrors = stageProblems(texts);
  const listError = serverErrors.stages ?? tooManyStages(rows.length);
  const stageError = (i: number) =>
    serverErrors[`stages.${i}`] ?? (attempted ? stageErrors[i] : undefined);

  function edit(id: number, text: string) {
    setRows((list) => list.map((r) => (r.id === id ? { ...r, text, fresh: false } : r)));
    setServerErrors({});
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setAttempted(true);
    setProblem(undefined);
    if (nameProblem(name) || stageErrors.some(Boolean) || tooManyStages(rows.length)) return;
    const body = { name: name.trim(), stages: texts.map((t) => t.trim()) };
    setBusy(true);
    const res = kind
      ? await apiPatch<{ jobType: JobTypeView }>(`/api/v1/job-types/${kind.id}`, body)
      : await apiPost<{ jobType: JobTypeView }>("/api/v1/job-types", body, {
          idempotencyKey: key.keyFor(body),
        });
    setBusy(false);
    if (!res.ok) {
      if (res.error.fields) setServerErrors(res.error.fields);
      else setProblem(res.error.message);
      return;
    }
    key.done();
    onSaved(
      res.data.jobType,
      kind ? `Saved ${res.data.jobType.name}.` : `Added ${res.data.jobType.name}.`,
    );
  }

  return (
    <Sheet open onClose={onClose} title={kind ? "Edit this kind of job" : "Add a kind of job"}>
      <form className="stack" onSubmit={onSubmit} noValidate>
        {problem ? <Notice tone="error">{problem}</Notice> : null}
        <TextInput
          label="Name"
          help="Like Dining table or Cutting board."
          name="kindName"
          value={name}
          onValueChange={(v) => {
            setName(v);
            setServerErrors({});
          }}
          error={nameError}
          autoComplete="off"
        />
        <ReorderList
          items={rows}
          itemKey={(r) => String(r.id)}
          itemLabel={(r, i) => r.text.trim() || `stage ${i + 1}`}
          onMove={(from, to) =>
            setRows((list) => {
              const next = [...list];
              next.splice(to, 0, next.splice(from, 1)[0]!);
              return next;
            })
          }
          onRemove={(i) => setRows((list) => list.filter((_, at) => at !== i))}
        >
          {(row, i) => (
            <TextInput
              label={`Stage ${i + 1}`}
              name={`stage${row.id}`}
              value={row.text}
              onValueChange={(v) => edit(row.id, v)}
              error={stageError(i)}
              autoComplete="off"
              autoFocus={row.fresh}
            />
          )}
        </ReorderList>
        {rows.length === 0 ? (
          <p className="bb-help">No stages yet. Add the steps this kind of job goes through.</p>
        ) : null}
        {listError ? <Notice tone="error">{listError}</Notice> : null}
        <Button
          variant="secondary"
          disabled={rows.length >= STAGES_MAX}
          onClick={() => setRows((list) => [...list, { id: nextRowId++, text: "", fresh: true }])}
        >
          Add a stage
        </Button>
        <Button type="submit" block loading={busy}>
          {kind ? "Save changes" : "Add this kind of job"}
        </Button>
      </form>
    </Sheet>
  );
}
