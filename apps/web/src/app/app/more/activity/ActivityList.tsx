"use client";

import { useState } from "react";
import { Button, Card, EmptyState, Notice } from "@/ui";
import { apiGet } from "@/lib/api-client";
import type { ActivityView } from "@/lib/activity";
import { formatSavedAt } from "@/lib/format-time";

interface Page {
  entries: ActivityView[];
  next: string | null;
}

export function ActivityList({ initial, timeZone }: { initial: Page; timeZone: string }) {
  const [entries, setEntries] = useState(initial.entries);
  const [next, setNext] = useState(initial.next);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  async function more() {
    if (!next) return;
    setBusy(true);
    setProblem(undefined);
    const res = await apiGet<Page>(`/api/v1/activity?limit=20&before=${encodeURIComponent(next)}`);
    setBusy(false);
    if (!res.ok) {
      setProblem(res.error.message);
      return;
    }
    setEntries((old) => [...old, ...res.data.entries]);
    setNext(res.data.next);
  }

  if (entries.length === 0) {
    return (
      <EmptyState title="Nothing yet">
        When you or your team change something, it shows up here.
      </EmptyState>
    );
  }

  return (
    <div className="stack">
      <Card title="Newest first">
        <ul className="bb-activity" aria-label="Activity">
          {entries.map((e) => (
            <li key={e.id}>
              <span className="bb-activity__what bb-break">
                <strong>{e.isYou ? "You" : e.who}</strong> {e.what}
              </span>
              <time className="bb-help" dateTime={e.at}>
                {formatSavedAt(e.at, timeZone)}
              </time>
            </li>
          ))}
        </ul>
      </Card>
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      {next ? (
        <Button variant="secondary" block loading={busy} onClick={() => void more()}>
          Show more
        </Button>
      ) : (
        <p className="bb-help">That is everything.</p>
      )}
    </div>
  );
}
