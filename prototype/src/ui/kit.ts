// The small kit of parts, matching the look of the real app (bb- classes).
import type { Working } from "@benchbook/engine";
import { append, clear, h, type Child } from "./dom";

export interface ButtonOpts {
  variant?: "secondary" | "quiet" | "danger";
  block?: boolean;
  id?: string;
  type?: "button" | "submit";
  disabled?: boolean;
  onClick?: (e: Event) => void;
  label?: string;
}

function btnClass(o: ButtonOpts): string {
  return ["bb-btn", o.variant ? `bb-btn--${o.variant}` : "", o.block ? "bb-btn--block" : ""]
    .filter(Boolean)
    .join(" ");
}

export function btn(text: string, o: ButtonOpts = {}): HTMLButtonElement {
  return h(
    "button",
    {
      class: btnClass(o),
      id: o.id,
      type: o.type ?? "button",
      disabled: o.disabled,
      "aria-label": o.label,
      onClick: o.onClick,
    },
    text,
  );
}

export function linkBtn(text: string, hash: string, o: ButtonOpts = {}): HTMLAnchorElement {
  return h("a", { class: btnClass(o), href: `#${hash}`, id: o.id }, text);
}

export interface FieldHandle {
  root: HTMLElement;
  control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  setError(message: string | null): void;
}

interface InputOpts {
  value?: string;
  onInput?: (value: string, e: Event) => void;
  inputmode?: "decimal" | "numeric" | "text";
  prefix?: string;
  suffix?: string;
  help?: string;
  type?: "text" | "date";
  placeholder?: string;
  maxlength?: number;
  readOnly?: boolean;
}

function wrapField(
  id: string,
  label: string,
  control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  ctl: HTMLElement,
  help?: string,
): FieldHandle {
  const helpEl = help ? h("p", { class: "bb-help", id: `${id}-help` }, help) : null;
  const errEl = h("p", { class: "bb-error", id: `${id}-error`, role: "alert", hidden: true });
  const describedBy = [helpEl ? `${id}-help` : "", `${id}-error`].filter(Boolean).join(" ");
  control.setAttribute("aria-describedby", describedBy);
  const root = h(
    "div",
    { class: "bb-field" },
    h("label", { class: "bb-label", for: id }, label),
    ctl,
    helpEl,
    errEl,
  );
  return {
    root,
    control,
    setError(message) {
      if (message) {
        errEl.textContent = message;
        errEl.hidden = false;
        control.setAttribute("aria-invalid", "true");
      } else {
        errEl.textContent = "";
        errEl.hidden = true;
        control.removeAttribute("aria-invalid");
      }
    },
  };
}

export function textField(id: string, label: string, o: InputOpts = {}): FieldHandle {
  const input = h("input", {
    id,
    type: o.type ?? "text",
    inputmode: o.type === "date" ? undefined : (o.inputmode ?? "text"),
    value: o.value ?? "",
    placeholder: o.placeholder,
    maxlength: o.maxlength,
    readonly: o.readOnly,
    autocomplete: "off",
    autocapitalize: o.inputmode === "text" || !o.inputmode ? "sentences" : "off",
    spellcheck: "false",
    onInput: (e) => o.onInput?.((e.target as HTMLInputElement).value, e),
  });
  const cls = ["bb-ctl", o.prefix ? "bb-ctl--prefix" : "", o.suffix ? "bb-ctl--suffix" : ""]
    .filter(Boolean)
    .join(" ");
  const ctl = h(
    "div",
    { class: cls },
    o.prefix
      ? h("span", { class: "bb-affix bb-affix--pre", "aria-hidden": "true" }, o.prefix)
      : null,
    input,
    o.suffix
      ? h("span", { class: "bb-affix bb-affix--suf", "aria-hidden": "true" }, o.suffix)
      : null,
  );
  return wrapField(id, label, input, ctl, o.help);
}

export function textArea(
  id: string,
  label: string,
  o: {
    value?: string;
    onInput?: (v: string) => void;
    help?: string;
    rows?: number;
    readOnly?: boolean;
  } = {},
): FieldHandle {
  const ta = h("textarea", {
    id,
    rows: o.rows ?? 3,
    readonly: o.readOnly,
    spellcheck: "false",
    onInput: (e) => o.onInput?.((e.target as HTMLTextAreaElement).value),
  });
  ta.value = o.value ?? "";
  return wrapField(id, label, ta, h("div", { class: "bb-ctl bb-ctl--area" }, ta), o.help);
}

export function selectField(
  id: string,
  label: string,
  options: [string, string][],
  value: string,
  onChange?: (value: string) => void,
  help?: string,
): FieldHandle {
  const sel = h("select", {
    id,
    onChange: (e) => onChange?.((e.target as HTMLSelectElement).value),
  });
  for (const [v, text] of options) {
    sel.appendChild(h("option", { value: v }, text));
  }
  if (!options.some(([v]) => v === value))
    sel.appendChild(h("option", { value }, value || "Choose"));
  sel.value = value;
  return wrapField(id, label, sel, h("div", { class: "bb-ctl" }, sel), help);
}

export function pills(
  id: string,
  legend: string,
  options: [string, string][],
  value: string,
  onChange: (value: string) => void,
): HTMLElement {
  const group = h("div", { class: "bb-pills", role: "presentation" });
  options.forEach(([v, text], i) => {
    const input = h("input", {
      type: "radio",
      name: id,
      id: `${id}-${i}`,
      value: v,
      checked: v === value,
      onChange: () => onChange(v),
    });
    group.appendChild(h("label", { class: "bb-pill" }, input, h("span", {}, text)));
  });
  return h(
    "fieldset",
    { class: "bb-field", id },
    h("legend", { class: "bb-label" }, legend),
    group,
  );
}

/**
 * One row of choices where nothing is chosen unless the maker taps one, with a
 * way to take the choice back. Used for the optional one-tap facts. Each choice
 * has the id `<id>-<code>`; the clear button is `<id>-clear`.
 */
export function choiceRow<T extends string>(
  id: string,
  legend: string,
  options: [T, string][],
  value: T | null,
  onChange: (value: T | null) => void,
  help?: string,
): HTMLElement {
  let current: T | null = value;
  const group = h("div", { class: "bb-pills", role: "presentation" });
  const inputs: HTMLInputElement[] = [];
  const clearBtn = btn("Clear", {
    variant: "quiet",
    id: `${id}-clear`,
    onClick: () => {
      current = null;
      for (const i of inputs) i.checked = false;
      sync();
      onChange(null);
    },
  });
  const sync = () => {
    clearBtn.hidden = current === null;
  };
  for (const [code, text] of options) {
    const input = h("input", {
      type: "radio",
      name: id,
      id: `${id}-${code}`,
      value: code,
      checked: code === current,
      onChange: () => {
        current = code;
        sync();
        onChange(code);
      },
    });
    inputs.push(input);
    group.appendChild(h("label", { class: "bb-pill" }, input, h("span", {}, text)));
  }
  sync();
  return h(
    "fieldset",
    { class: "bb-field", id },
    h("legend", { class: "bb-label" }, legend),
    help ? h("p", { class: "bb-help" }, help) : null,
    group,
    clearBtn,
  );
}

export function card(children: Child[], dark = false, extra = ""): HTMLElement {
  return h(
    "section",
    { class: `bb-card${dark ? " bb-card--dark" : ""}${extra ? " " + extra : ""}` },
    ...children,
  );
}

export function bigNumber(
  label: string,
  value: string,
  note?: string,
  tone?: "good" | "warn" | "empty",
  id?: string,
) {
  return h(
    "div",
    { class: "bb-big" },
    h("div", { class: "bb-big__label" }, label),
    h("div", { class: `bb-big__value${tone ? ` bb-big__value--${tone}` : ""}`, id }, value),
    note ? h("div", { class: "bb-big__note" }, note) : null,
  );
}

export function rows(items: [string, string | Node][], id?: string): HTMLElement {
  const dl = h("dl", { class: "bb-rows", id });
  for (const [k, v] of items) dl.appendChild(h("div", {}, h("dt", {}, k), h("dd", {}, v)));
  return dl;
}

export function notice(
  kind: "info" | "success" | "warning" | "error",
  title: string | null,
  body?: Child,
  id?: string,
) {
  return h(
    "div",
    { class: `bb-notice bb-notice--${kind}`, id, role: kind === "error" ? "alert" : undefined },
    title ? h("strong", {}, title) : null,
    body ? h("span", {}, body) : null,
  );
}

/** "Show the math": the engine's ordered working steps, as plain text. */
export function workingBlock(
  steps: Working | null,
  id?: string,
): { root: HTMLDetailsElement; update(steps: Working | null): void } {
  const list = h("ol");
  const root = h("details", { class: "bb-working", id }, h("summary", {}, "Show the math"), list);
  const update = (s: Working | null) => {
    clear(list);
    for (const step of s ?? []) {
      list.appendChild(
        h(
          "li",
          {},
          h("strong", {}, step.label),
          h("span", { class: "bb-working__formula" }, step.formula),
          h("span", { class: "bb-working__value" }, step.value),
        ),
      );
    }
  };
  update(steps);
  return { root, update };
}

export function empty(title: string, body: string, action?: HTMLElement) {
  return h("div", { class: "bb-empty" }, h("h2", {}, title), h("p", {}, body), action ?? null);
}

export function pageHeader(title: string, sub?: string, back?: { text: string; hash: string }) {
  const el = h(
    "header",
    { class: "bb-header" },
    back ? h("a", { class: "bb-header__back", href: `#${back.hash}` }, `‹ ${back.text}`) : null,
    h("h1", { id: "page-title", tabindex: "-1" }, title),
    sub ? h("p", { class: "bb-header__sub" }, sub) : null,
  );
  return el;
}

export function stack(children: Child[], id?: string): HTMLElement {
  const el = h("div", { class: "bb-stack", id });
  append(el, children);
  return el;
}
