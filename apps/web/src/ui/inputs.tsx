import type {
  ChangeEvent,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import { cx } from "./cx";
import { Field } from "./Field";

type FieldText = {
  label: string;
  help?: string;
  error?: string;
};

type BaseInput = Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "size" | "prefix">;

export type TextInputProps = BaseInput &
  FieldText & {
    /** Called with the text as typed. */
    onValueChange?: (value: string) => void;
  };

function pass(onValueChange?: (value: string) => void) {
  return (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => onValueChange?.(e.target.value);
}

function Control({
  prefix,
  suffix,
  children,
}: {
  prefix?: ReactNode;
  suffix?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className={cx("bb-ctl", prefix && "bb-ctl--prefix", suffix && "bb-ctl--suffix")}>
      {prefix ? (
        <span className="bb-affix bb-affix--pre" aria-hidden="true">
          {prefix}
        </span>
      ) : null}
      {children}
      {suffix ? (
        <span className="bb-affix bb-affix--suf" aria-hidden="true">
          {suffix}
        </span>
      ) : null}
    </span>
  );
}

/** A single line of text. */
export function TextInput({ label, help, error, onValueChange, id, ...rest }: TextInputProps) {
  return (
    <Field label={label} help={help} error={error} id={id}>
      {(control) => (
        <Control>
          <input type="text" {...rest} {...control} onChange={pass(onValueChange)} />
        </Control>
      )}
    </Field>
  );
}

export type MoneyInputProps = Omit<TextInputProps, "type" | "inputMode">;

/**
 * Shows a "$" and opens the number pad on a phone. It hands back exactly what
 * was typed, as a string. It never formats, rounds or does any math: turning
 * the text into cents is the job of the code that uses it.
 */
export function MoneyInput({ label, help, error, onValueChange, id, ...rest }: MoneyInputProps) {
  return (
    <Field label={label} help={help} error={error} id={id}>
      {(control) => (
        <Control prefix="$">
          <input
            autoComplete="off"
            {...rest}
            {...control}
            type="text"
            inputMode="decimal"
            onChange={pass(onValueChange)}
          />
        </Control>
      )}
    </Field>
  );
}

export type NumberInputProps = Omit<TextInputProps, "type" | "inputMode"> & {
  /** Text after the number, such as "%" or "hrs". */
  suffix?: string;
};

/** A plain number with the number pad on a phone and an optional suffix. Hands back a string. */
export function NumberInput({
  label,
  help,
  error,
  suffix,
  onValueChange,
  id,
  ...rest
}: NumberInputProps) {
  return (
    <Field label={label} help={help} error={error} id={id}>
      {(control) => (
        <Control suffix={suffix}>
          <input
            autoComplete="off"
            {...rest}
            {...control}
            type="text"
            inputMode="decimal"
            onChange={pass(onValueChange)}
          />
        </Control>
      )}
    </Field>
  );
}

export type SelectOption = { value: string; label: string; disabled?: boolean };

export type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange" | "children"> &
  FieldText & {
    options: SelectOption[];
    /** Text of an empty first choice, such as "Pick one". Leave out for none. */
    placeholder?: string;
    onValueChange?: (value: string) => void;
  };

/** A drop-down list using the phone's own picker. */
export function Select({
  label,
  help,
  error,
  options,
  placeholder,
  onValueChange,
  id,
  ...rest
}: SelectProps) {
  return (
    <Field label={label} help={help} error={error} id={id}>
      {(control) => (
        <Control>
          <select {...rest} {...control} onChange={pass(onValueChange)}>
            {placeholder ? <option value="">{placeholder}</option> : null}
            {options.map((o) => (
              <option key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </option>
            ))}
          </select>
        </Control>
      )}
    </Field>
  );
}

export type TextAreaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange"> &
  FieldText & {
    /** Called with the text as typed. */
    onValueChange?: (value: string) => void;
  };

/** Several lines of text, such as a note. Three lines tall to start; the person can pull it taller. */
export function TextArea({
  label,
  help,
  error,
  onValueChange,
  id,
  rows = 3,
  ...rest
}: TextAreaProps) {
  return (
    <Field label={label} help={help} error={error} id={id}>
      {(control) => (
        <Control>
          <textarea
            rows={rows}
            {...rest}
            {...control}
            onChange={(e) => onValueChange?.(e.target.value)}
          />
        </Control>
      )}
    </Field>
  );
}
