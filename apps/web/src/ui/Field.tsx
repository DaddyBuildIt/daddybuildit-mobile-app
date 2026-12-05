import { useId, type ReactNode } from "react";

/** What a control needs to be tied to its label, help and error text. */
export type ControlProps = {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
};

export type FieldProps = {
  label: string;
  /** Short hint under the control. */
  help?: string;
  /** Plain-words problem. When set, the control is marked invalid. */
  error?: string;
  /** Use your own id for the control. Otherwise one is made. */
  id?: string;
  className?: string;
  /** Receives the props to spread on the control. */
  children: (control: ControlProps) => ReactNode;
};

/**
 * A label, a control, optional help and optional error text. The label is tied
 * with `for`, and help and error are tied with `aria-describedby`.
 */
export function Field({ label, help, error, id, className, children }: FieldProps) {
  const auto = useId();
  const controlId = id ?? `f${auto.replace(/:/g, "")}`;
  const helpId = help ? `${controlId}-help` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  const describedBy = [helpId, errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div className={className ? `bb-field ${className}` : "bb-field"}>
      <label className="bb-label" htmlFor={controlId}>
        {label}
      </label>
      {children({
        id: controlId,
        "aria-describedby": describedBy,
        "aria-invalid": error ? true : undefined,
      })}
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
    </div>
  );
}
