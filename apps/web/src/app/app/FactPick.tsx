import { useRef } from "react";
import { Button, PillGroup } from "@/ui";
import type { FactOption } from "@/lib/facts";

/**
 * A one-tap, optional question: one row of choices, nothing chosen to begin
 * with, and a plain way to take the choice back. It never blocks the step it
 * sits in. `value` is "" when nothing is chosen.
 */
export function FactPick({
  legend,
  name,
  options,
  value,
  onChange,
  disabled,
}: {
  legend: string;
  name: string;
  options: FactOption[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  function clear() {
    onChange("");
    // The button goes away with the choice, so keep the place: the first choice takes focus.
    box.current?.querySelector<HTMLInputElement>('input[type="radio"]:not(:disabled)')?.focus();
  }
  return (
    <div className="stack" ref={box}>
      <PillGroup
        legend={legend}
        help="Optional. You can skip this."
        name={name}
        options={options}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
      />
      {value !== "" ? (
        <div>
          <Button variant="secondary" disabled={disabled} onClick={clear}>
            Clear my choice
          </Button>
        </div>
      ) : null}
    </div>
  );
}
