"use client";

import { useState } from "react";
import { Card, EmptyState } from "@/ui";
import type { KindLessons } from "@/lib/closeout";
import { LessonsPanel } from "../../LessonsPanel";

/** Every kind of work with a suggestion waiting, a multiplier in use or closed jobs behind it. */
export function LessonsManager({ initial }: { initial: KindLessons[] }) {
  const [kinds, setKinds] = useState(initial);
  const waiting = kinds.reduce((n, k) => n + k.offers.length, 0);

  if (kinds.length === 0) {
    return (
      <EmptyState title="Nothing to learn from yet">
        When you close out jobs of the same kind, this page shows what they taught you. A kind of
        work needs 3 closed jobs on a stage before there is a suggestion.
      </EmptyState>
    );
  }
  return (
    <>
      <p aria-live="polite">
        {waiting === 0
          ? "No suggestion is waiting for you."
          : waiting === 1
            ? "1 suggestion is waiting for you."
            : `${waiting} suggestions are waiting for you.`}
      </p>
      {kinds.map((lessons) => (
        <Card key={lessons.kind?.id ?? "none"} title={lessons.kind?.name ?? "No kind of work"}>
          <LessonsPanel
            lessons={lessons}
            onChange={(next) =>
              setKinds((all) => all.map((k) => (k.kind?.id === next.kind?.id ? next : k)))
            }
          />
        </Card>
      ))}
    </>
  );
}
