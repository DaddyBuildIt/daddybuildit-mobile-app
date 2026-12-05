// A confirmation inside the page. The viewer never shows alert() or confirm().
import { h } from "./dom";
import { btn, textField } from "./kit";
import type { ConfirmOptions } from "./ctx";

export function openConfirm(root: HTMLElement, opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const opener = document.activeElement as HTMLElement | null;
    let typed: ReturnType<typeof textField> | null = null;
    const ok = btn(opts.confirmLabel, {
      variant: opts.danger ? "danger" : undefined,
      id: "dialog-confirm",
      disabled: !!opts.typeWord,
    });
    const cancel = btn("Cancel", { variant: "secondary", id: "dialog-cancel" });
    if (opts.typeWord) {
      typed = textField("dialog-type", `Type ${opts.typeWord} to go ahead`, {
        onInput: (v) => {
          ok.disabled = v.trim() !== opts.typeWord;
        },
      });
    }
    const panel = h(
      "div",
      {
        class: "bb-sheet",
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": "dialog-title",
        tabindex: "-1",
      },
      h("div", { class: "bb-sheet__handle", "aria-hidden": "true" }),
      h("h2", { id: "dialog-title" }, opts.title),
      h("p", {}, opts.message),
      typed?.root ?? null,
      h("div", { class: "bb-stack" }, ok, cancel),
    );
    const backdrop = h("div", { class: "bb-sheet-backdrop" }, panel);
    const close = (answer: boolean) => {
      backdrop.remove();
      document.removeEventListener("keydown", onKey, true);
      opener?.focus?.();
      resolve(answer);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(false);
      } else if (e.key === "Tab") {
        const items = Array.from(panel.querySelectorAll<HTMLElement>("input, button")).filter(
          (x) => !(x as HTMLButtonElement).disabled,
        );
        if (items.length === 0) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    ok.addEventListener("click", () => close(true));
    cancel.addEventListener("click", () => close(false));
    document.addEventListener("keydown", onKey, true);
    root.appendChild(backdrop);
    (typed?.control ?? cancel).focus();
  });
}
