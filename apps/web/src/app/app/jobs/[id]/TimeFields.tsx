"use client";

import { NumberInput, Select } from "@/ui";

/** A stage list and hours and minutes in two whole-number boxes. The parent keeps the text. */
export function TimeFields({
  idPrefix,
  stages,
  stage,
  onStage,
  hours,
  minutes,
  onHours,
  onMinutes,
  hoursError,
  minutesError,
}: {
  idPrefix: string;
  stages: string[];
  stage: string;
  onStage: (stage: string) => void;
  hours: string;
  minutes: string;
  onHours: (value: string) => void;
  onMinutes: (value: string) => void;
  hoursError?: string;
  minutesError?: string;
}) {
  return (
    <>
      <Select
        label="Stage"
        id={`${idPrefix}-stage`}
        value={stage}
        options={stages.map((s) => ({ value: s, label: s }))}
        onValueChange={onStage}
      />
      <div className="bb-two">
        <NumberInput
          label="Hours"
          id={`${idPrefix}-hours`}
          suffix="h"
          value={hours}
          error={hoursError}
          onValueChange={onHours}
        />
        <NumberInput
          label="Minutes"
          id={`${idPrefix}-minutes`}
          suffix="min"
          value={minutes}
          error={minutesError}
          onValueChange={onMinutes}
        />
      </div>
    </>
  );
}
