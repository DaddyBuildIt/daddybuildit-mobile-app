import { useId } from "react";
import { cx } from "./cx";

export type PillOption = { value: string; label: string; disabled?: boolean };

export type PillGroupProps = {
  /** The question the pills answer. Read out as the group name. */
  legend: string;
  options: PillOption[];
  /** Controlled value. Use with onValueChange. */
  value?: string;
  /** Starting value when you do not control it. */
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Radio group name. Made for you when left out. */
  name?: string;
  /** One pill per line. */
  stack?: boolean;
  help?: string;
  error?: string;
  disabled?: boolean;
};

/** Radio buttons drawn as pills. Arrow keys move between them, as with any radio group. */
export function PillGroup({
  legend,
  options,
  value,
  defaultValue,
  onValueChange,
  name,
  stack,
  help,
  error,
  disabled,
}: PillGroupProps) {
  const auto = useId().replace(/:/g, "");
  const groupName = name ?? `pg${auto}`;
  const helpId = help ? `${groupName}-help` : undefined;
  const errorId = error ? `${groupName}-error` : undefined;
  const describedBy = [helpId, errorId].filter(Boolean).join(" ") || undefined;
  const controlled = value !== undefined;
  return (
    <fieldset className="bb-field" aria-describedby={describedBy} disabled={disabled}>
      <legend className="bb-label">{legend}</legend>
      <div className={cx("bb-pills", stack && "bb-pills--stack")}>
        {options.map((o) => (
          <label className="bb-pill" key={o.value}>
            <input
              type="radio"
              name={groupName}
              value={o.value}
              disabled={o.disabled}
              {...(controlled
                ? { checked: value === o.value }
                : { defaultChecked: defaultValue === o.value })}
              onChange={() => onValueChange?.(o.value)}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
      {help ? (
        <span className="bb-help" id={helpId}>
          {help}
        </span>
      ) : null}
      {error ? (
        <span className="bb-error" id={errorId} role="alert">
          <span className="bb-sr-only">Problem: </span>
          {error}
        </span>
      ) : null}
    </fieldset>
  );
}
