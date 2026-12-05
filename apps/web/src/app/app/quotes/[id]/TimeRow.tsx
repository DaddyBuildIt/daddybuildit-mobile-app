"use client";

import { formatCents } from "@benchbook/engine";
import { useState } from "react";
import { Button, NumberInput } from "@/ui";
import { readTime, splitMinutes, type LabourRow } from "@/lib/quote-form";
import { formatMinutes } from "@/lib/quotes";

/**
 * One stage: hours and minutes in two boxes. The row keeps what is typed,
 * and tells its parent the whole minutes, or that the boxes need a look
 * (`null`). Time is stored as whole minutes and never shown as decimal hours.
 */
export function TimeRow({
  row,
  totalCents,
  onChange,
  onRemove,
}: {
  row: LabourRow;
  /** What this stage costs, from the engine. */
  totalCents: number | undefined;
  onChange: (minutes: number | null) => void;
  onRemove: () => void;
}) {
  const start = splitMinutes(row.minutes);
  const [hours, setHours] = useState(String(start.hours));
  const [minutes, setMinutes] = useState(String(start.minutes));
  const read = readTime(hours, minutes);

  function change(h: string, m: string) {
    const next = readTime(h, m);
    onChange(next.total ?? null);
  }

  return (
    <div className="stack">
      <div className="bb-item__head">
        <strong className="bb-break">{row.stage}</strong>
        <span className="bb-item__amount">
          {formatMinutes(row.minutes)}
          {totalCents === undefined ? "" : `, ${formatCents(totalCents)}`}
        </span>
      </div>
      <div className="bb-two">
        <NumberInput
          label={`${row.stage} hours`}
          suffix="h"
          name={`hours-${row.id}`}
          value={hours}
          onValueChange={(v) => {
            setHours(v);
            change(v, minutes);
          }}
          error={read.hoursError}
        />
        <NumberInput
          label={`${row.stage} minutes`}
          suffix="min"
          name={`minutes-${row.id}`}
          value={minutes}
          onValueChange={(v) => {
            setMinutes(v);
            change(hours, v);
          }}
          error={read.minutesError}
        />
      </div>
      <div>
        <Button variant="quiet" onClick={onRemove}>
          Remove<span className="bb-sr-only"> {row.stage}</span>
        </Button>
      </div>
    </div>
  );
}
