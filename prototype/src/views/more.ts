import { ENGINE_VERSION } from "../calc";
import { exportText, parseExport } from "../exportdata";
import { findDownloads } from "../platform";
import { ShapeError } from "../validate";
import { h } from "../ui/dom";
import {
  btn,
  card,
  linkBtn,
  notice,
  pageHeader,
  rows,
  stack,
  textArea,
  textField,
} from "../ui/kit";
import type { Ctx, View } from "../ui/ctx";
import { formatCents } from "../calc";

export const NOTICE_TEXT =
  "This phone version is for trying the flow in your own shop. Do not type customer names, phone numbers or emails here yet.";

export function moreView(ctx: Ctx): View {
  const store = ctx.store;
  const rate = store.rate();
  const mode = store.state.shop.mode;
  const item = (title: string, meta: string, hash: string, id: string) =>
    h(
      "li",
      {},
      h(
        "a",
        { class: "bb-listlink", href: `#${hash}`, id },
        h("span", { class: "bb-listlink__title" }, title),
        h("span", { class: "bb-listlink__meta" }, meta),
      ),
    );
  const list = h(
    "ul",
    { class: "bb-list", id: "more-list" },
    item(
      "Shop rate",
      rate ? `${formatCents(rate.rateCents)} an hour` : "Not set yet",
      "shoprate",
      "more-shoprate",
    ),
    item("Your numbers", "What your jobs and quotes say", "numbers", "more-numbers"),
    item("Kinds of job", `${store.state.shop.kinds.length} kinds`, "kinds", "more-kinds"),
    item("Stages", `${store.state.shop.stages.length} stages`, "stages", "more-stages"),
    item(
      "What your past jobs taught you",
      "Suggestions from finished jobs",
      "suggestions",
      "more-suggestions",
    ),
    item("Export everything", "One file of all your shop's data", "export", "more-export"),
    item(
      "Restore from an export",
      "Replace what is here with an export",
      "restore",
      "more-restore",
    ),
  );

  const sampleButton =
    mode === "sample"
      ? btn("Clear the made-up shop", {
          variant: "secondary",
          block: true,
          id: "more-clear-sample",
          onClick: async () => {
            const yes = await ctx.confirm({
              title: "Clear the made-up shop?",
              message: "The example quotes and jobs will go away.",
              confirmLabel: "Clear it",
              danger: true,
            });
            if (!yes) return;
            store.clearAll();
            ctx.go("welcome");
          },
        })
      : btn("Load the made-up shop", {
          variant: "secondary",
          block: true,
          id: "more-load-sample",
          onClick: async () => {
            if (mode === "real") {
              const yes = await ctx.confirm({
                title: "Replace your data with a made-up shop?",
                message:
                  "Your own quotes and jobs on this phone would be replaced. Export first if you want a copy.",
                confirmLabel: "Replace my data",
                danger: true,
              });
              if (!yes) return;
            }
            try {
              await store.loadSample();
              ctx.go("today");
            } catch {
              ctx.toast("The made-up shop could not load.");
            }
          },
        });

  return stack([
    pageHeader("More", "Your shop, your data."),
    list,
    card([
      h("h2", {}, "Made-up shop"),
      h("p", {}, "A shop with invented quotes and jobs, for looking around."),
      sampleButton,
    ]),
    card([
      h("h2", {}, "Delete everything"),
      h(
        "p",
        {},
        "Removes all your shop's data from this phone and from saved copies. This cannot be undone.",
      ),
      btn("Delete everything", {
        variant: "danger",
        block: true,
        id: "more-delete-all",
        onClick: async () => {
          const yes = await ctx.confirm({
            title: "Delete everything?",
            message:
              "All your quotes, jobs and settings will be removed. Export first if you want a copy.",
            confirmLabel: "Delete everything",
            danger: true,
            typeWord: "DELETE",
          });
          if (!yes) return;
          store.clearAll();
          ctx.toast("Everything is deleted.");
          ctx.go("welcome");
        },
      }),
    ]),
    rows([["Pricing engine version", ENGINE_VERSION]], "more-engine"),
    notice("info", "Please note", NOTICE_TEXT, "more-notice"),
  ]);
}

export function listEditorView(ctx: Ctx, which: "kinds" | "stages"): View {
  const store = ctx.store;
  const title = which === "kinds" ? "Kinds of job" : "Stages";
  const help =
    which === "kinds"
      ? "Quotes are grouped by kind of job. Suggestions work for one kind at a time."
      : "The steps a job goes through, like Milling or Finish. Hours are quoted and logged by stage.";
  const ul = h("ul", { class: "bb-list", id: `${which}-list` });
  for (const name of store.state.shop[which]) {
    ul.appendChild(
      h(
        "li",
        { class: "bb-logrow" },
        h("strong", {}, name),
        btn("Remove", {
          variant: "quiet",
          label: `Remove ${name}`,
          onClick: () => {
            store.removeFromList(which, name);
            ctx.refresh(`${which}-add`);
          },
        }),
      ),
    );
  }
  let value = "";
  const field = textField(`${which}-add`, which === "kinds" ? "New kind of job" : "New stage", {
    maxlength: 60,
    onInput: (v) => (value = v),
  });
  const form = h(
    "form",
    {
      class: "bb-stack",
      id: `${which}-form`,
      onSubmit: (e) => {
        e.preventDefault();
        const err = store.addToList(which, value);
        if (err) {
          field.setError(err);
          return;
        }
        ctx.refresh(`${which}-add`);
      },
    },
    field.root,
    btn("Add", { type: "submit", block: true, id: `${which}-add-submit` }),
  );
  return stack([
    pageHeader(title, help, { text: "More", hash: "more" }),
    store.state.shop[which].length === 0 ? notice("info", null, "Nothing here yet.") : ul,
    card([h("h2", {}, "Add one"), form]),
    which === "stages"
      ? h("p", { class: "bb-help" }, "Removing a stage does not change quotes you already made.")
      : null,
  ]);
}

export function exportView(ctx: Ctx): View {
  const store = ctx.store;
  const build = () => exportText(store.state, ENGINE_VERSION, new Date().toISOString());
  const area = textArea("export-text", "Everything, as one piece of text", {
    value: build(),
    rows: 10,
    readOnly: true,
    help: "Keep it somewhere safe. You can paste it back in with Restore.",
  });
  const saveBtn = btn("Save as a file", { block: true, id: "export-save" });
  saveBtn.hidden = true;
  void findDownloads().then((dl) => {
    if (!dl) return;
    saveBtn.hidden = false;
    saveBtn.addEventListener("click", () => {
      const text = build();
      area.control.value = text;
      const day = new Date().toISOString().slice(0, 10);
      dl.save({ filename: `benchbook-export-${day}.json`, data: text }).then(
        () => ctx.toast("Saved."),
        () => ctx.toast("The file was not saved."),
      );
    });
  });
  const fallback = () => {
    area.control.focus();
    (area.control as HTMLTextAreaElement).select();
    ctx.toast("It could not copy by itself. The text is selected, so copy it by hand.");
  };
  const copyBtn = btn("Copy", {
    variant: "secondary",
    block: true,
    id: "export-copy",
    onClick: () => {
      const text = build();
      area.control.value = text;
      let p: Promise<void>;
      try {
        p = navigator.clipboard.writeText(text);
      } catch {
        p = Promise.reject(new Error("no clipboard"));
      }
      p.then(() => ctx.toast("Copied."), fallback);
    },
  });
  return stack([
    pageHeader("Export everything", "Your data is yours. This is all of it.", {
      text: "More",
      hash: "more",
    }),
    stack([saveBtn, copyBtn]),
    area.root,
  ]);
}

export function restoreView(ctx: Ctx): View {
  const store = ctx.store;
  const area = textArea("restore-text", "Paste an export here", { rows: 8 });
  const result = h("div", { class: "bb-stack", id: "restore-result", "aria-live": "polite" });
  const check = btn("Check it", {
    block: true,
    id: "restore-check",
    onClick: () => {
      result.replaceChildren();
      area.setError(null);
      let next;
      try {
        next = parseExport(area.control.value);
      } catch (e) {
        area.setError(e instanceof ShapeError ? e.message : "That could not be read.");
        return;
      }
      const q = Object.keys(next.quotes).length;
      const j = Object.keys(next.jobs).length;
      result.appendChild(
        card([
          h("h2", {}, "This export looks good"),
          rows([
            ["Quotes", String(q)],
            ["Jobs", String(j)],
            ["Made-up shop", next.shop.mode === "sample" ? "Yes" : "No"],
          ]),
          h("p", {}, "Restoring replaces everything now on this phone."),
          btn("Replace everything with this", {
            variant: "danger",
            block: true,
            id: "restore-go",
            onClick: async () => {
              const yes = await ctx.confirm({
                title: "Replace everything?",
                message: "What is on this phone now will be replaced by this export.",
                confirmLabel: "Replace everything",
                danger: true,
              });
              if (!yes) return;
              store.replaceAll(next);
              ctx.toast("Restored.");
              ctx.go("today");
            },
          }),
        ]),
      );
    },
  });
  return stack([
    pageHeader("Restore from an export", "Paste the text you saved with Export everything.", {
      text: store.hasData ? "More" : "Start",
      hash: store.hasData ? "more" : "welcome",
    }),
    area.root,
    check,
    result,
    linkBtn("Cancel", store.hasData ? "more" : "welcome", {
      variant: "quiet",
      id: "restore-cancel",
    }),
  ]);
}
