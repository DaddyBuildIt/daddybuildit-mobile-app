"use client";

import { useState } from "react";
import { Button, ButtonRow, Card, EmptyState, Notice, Toast } from "@/ui";
import { apiPatch, apiPost } from "@/lib/api-client";
import { STARTER_KINDS, type JobTypeView } from "@/lib/kinds";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";
import { KindEditor } from "./KindEditor";

type Editing = { kind: JobTypeView | null } | null;

const summary = (k: JobTypeView) =>
  k.stages.length === 0
    ? "No stages yet."
    : `${k.stages.length} ${k.stages.length === 1 ? "stage" : "stages"}: ${k.stages.join(", ")}`;

/** Live kinds first by name, archived last, the way the API lists them. */
const sorted = (list: JobTypeView[]) =>
  [...list].sort(
    (a, b) =>
      Number(a.archived) - Number(b.archived) ||
      a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
  );

export function KindsManager({ initial }: { initial: JobTypeView[] }) {
  const [kinds, setKinds] = useState(() => sorted(initial));
  const [editing, setEditing] = useState<Editing>(null);
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [toast, setToast] = useState<string>();
  const key = useIdempotencyKey();

  const live = kinds.filter((k) => !k.archived);
  const archived = kinds.filter((k) => k.archived);

  function put(kind: JobTypeView) {
    setKinds((list) => sorted([...list.filter((k) => k.id !== kind.id), kind]));
  }

  async function addStarter(starter: (typeof STARTER_KINDS)[number]) {
    setBusy(starter.name);
    setProblem(undefined);
    const res = await apiPost<{ jobType: JobTypeView }>("/api/v1/job-types", starter, {
      idempotencyKey: key.keyFor(starter),
    });
    setBusy(undefined);
    if (!res.ok) {
      setProblem(res.error.message);
      return;
    }
    key.done();
    put(res.data.jobType);
    setToast(`Added ${starter.name}.`);
  }

  async function setArchived(kind: JobTypeView, archive: boolean) {
    setBusy(kind.id);
    setProblem(undefined);
    const res = await apiPatch<{ jobType: JobTypeView }>(`/api/v1/job-types/${kind.id}`, {
      archived: archive,
    });
    setBusy(undefined);
    if (!res.ok) {
      setProblem(res.error.message);
      return;
    }
    put(res.data.jobType);
    setToast(
      archive ? `Archived ${kind.name}. You can bring it back below.` : `${kind.name} is back.`,
    );
  }

  return (
    <>
      {problem ? <Notice tone="error">{problem}</Notice> : null}

      {kinds.length === 0 ? (
        <EmptyState
          title="No kinds of job yet"
          action={
            <Button variant="secondary" onClick={() => setEditing({ kind: null })}>
              Start your own
            </Button>
          }
        >
          Tap one to start from, or make your own. You can change the steps any time.
        </EmptyState>
      ) : (
        <Button block onClick={() => setEditing({ kind: null })}>
          Add a kind of job
        </Button>
      )}

      {kinds.length === 0 ? (
        <Card title="Start from one of these">
          <ButtonRow>
            {STARTER_KINDS.map((s) => (
              <Button
                key={s.name}
                variant="secondary"
                loading={busy === s.name}
                disabled={busy !== undefined}
                onClick={() => void addStarter(s)}
              >
                {s.name}
              </Button>
            ))}
          </ButtonRow>
        </Card>
      ) : null}

      {live.map((k) => (
        <Card key={k.id} title={k.name}>
          <div className="stack">
            <p className="bb-break">{summary(k)}</p>
            <ButtonRow>
              <Button variant="secondary" onClick={() => setEditing({ kind: k })}>
                Edit<span className="bb-sr-only"> {k.name}</span>
              </Button>
              <Button
                variant="secondary"
                loading={busy === k.id}
                onClick={() => void setArchived(k, true)}
              >
                Archive<span className="bb-sr-only"> {k.name}</span>
              </Button>
            </ButtonRow>
          </div>
        </Card>
      ))}

      {archived.length > 0 ? (
        <Card title="Archived">
          <div className="stack">
            <p className="bb-help">
              These are hidden when you start a quote. Bring one back any time.
            </p>
            {archived.map((k) => (
              <div key={k.id} className="stack">
                <strong className="bb-break">{k.name}</strong>
                <ButtonRow>
                  <Button
                    variant="secondary"
                    loading={busy === k.id}
                    onClick={() => void setArchived(k, false)}
                  >
                    Bring back<span className="bb-sr-only"> {k.name}</span>
                  </Button>
                </ButtonRow>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {editing ? (
        <KindEditor
          key={editing.kind?.id ?? "new"}
          kind={editing.kind}
          onClose={() => setEditing(null)}
          onSaved={(kind, message) => {
            put(kind);
            setEditing(null);
            setToast(message);
          }}
        />
      ) : null}

      <Toast
        open={toast !== undefined}
        tone="success"
        message={toast ?? ""}
        onClose={() => setToast(undefined)}
      />
    </>
  );
}
