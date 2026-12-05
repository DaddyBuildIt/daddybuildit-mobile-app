import { closedJobsOfKind, num, plainError, suggestionsForKind } from "../calc";
import { h } from "../ui/dom";
import { btn, card, empty, notice, pageHeader, stack, textField } from "../ui/kit";
import type { Ctx, View } from "../ui/ctx";
import { plainMultiplier } from "../util";

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "x"
  );
}

export function sentence(
  stage: string,
  multiplier: number,
  jobs: number,
  clamped: boolean,
): string {
  const times = plainMultiplier(multiplier);
  let text: string;
  if (multiplier === 1) text = `${stage} has matched what you quoted, on ${jobs} jobs.`;
  else if (multiplier < 1)
    text = `${stage} has taken about ${times} times what you quoted (less than you thought), on ${jobs} jobs.`;
  else text = `${stage} has taken about ${times} times what you quoted, on ${jobs} jobs.`;
  return clamped ? `${text} The number is held to a safe limit.` : text;
}

export function suggestionsView(ctx: Ctx): View {
  const store = ctx.store;
  const state = store.state;
  const kinds = [...state.shop.kinds];
  for (const j of Object.values(state.jobs))
    if (j.status === "closed" && !kinds.includes(j.kind)) kinds.push(j.kind);
  const sections: HTMLElement[] = [];

  for (const kind of kinds) {
    const closed = closedJobsOfKind(state, kind);
    if (closed.length === 0) continue;
    const ks = slug(kind);
    if (closed.length < 3) {
      sections.push(
        card([
          h("h2", {}, kind),
          h(
            "p",
            {},
            `${closed.length} finished ${closed.length === 1 ? "job" : "jobs"} so far. Suggestions start at 3.`,
          ),
        ]),
      );
      continue;
    }
    const result = suggestionsForKind(state, kind);
    if (!result) continue;
    const names = new Map(Object.values(state.jobs).map((j) => [j.id, j.name]));
    const cards: HTMLElement[] = [];
    for (const s of result.suggestions) {
      const sid = `sug-${ks}-${slug(s.stage)}`;
      const acceptedValue = state.misc.accepted[kind]?.[s.stage];
      const dismissedAt = state.misc.dismissed[kind]?.[s.stage];
      const dismissed = dismissedAt !== undefined && dismissedAt >= s.jobIds.length;
      const field = textField(`${sid}-mult`, "Multiplier to use", {
        value: String(acceptedValue ?? s.multiplier),
        inputmode: "decimal",
        help: "You can change it before you accept.",
      });
      const readValue = (): number | null => {
        field.setError(null);
        try {
          const text = field.control.value.trim();
          if (!/^\d+(\.\d{1,3})?$/.test(text)) throw new Error("x");
          const n = num(text, "multiplier");
          if (n < 0.5 || n > 3) throw new Error("x");
          return n;
        } catch (e) {
          field.setError(
            e instanceof Error && e.message === "x"
              ? "Use a number from 0.5 to 3, with up to 3 decimals."
              : plainError(e).message,
          );
          return null;
        }
      };
      const behind = h(
        "details",
        { class: "bb-working" },
        h("summary", {}, "Jobs behind this"),
        h(
          "ul",
          { class: "bb-bullets" },
          ...s.jobIds.map((id, i) =>
            h("li", {}, `${names.get(id) ?? "A job"}: x${plainMultiplier(s.ratios[i] ?? 0)}`),
          ),
        ),
      );
      const buttons: HTMLElement[] = [];
      if (dismissed) {
        buttons.push(
          btn("Bring it back", {
            variant: "secondary",
            id: `${sid}-restore`,
            onClick: () => {
              if (state.misc.dismissed[kind]) delete state.misc.dismissed[kind][s.stage];
              store.commit(["misc"]);
              ctx.refresh(`${sid}-accept`);
            },
          }),
        );
      } else if (acceptedValue !== undefined) {
        buttons.push(
          btn("Save my change", {
            id: `${sid}-accept`,
            onClick: () => {
              const n = readValue();
              if (n === null) return;
              store.acceptSuggestion(kind, s.stage, n);
              ctx.toast("Saved.");
              ctx.refresh(`${sid}-accept`);
            },
          }),
          btn("Stop using it", {
            variant: "secondary",
            id: `${sid}-forget`,
            onClick: () => {
              store.forgetAccepted(kind, s.stage);
              ctx.refresh(`${sid}-forget`);
            },
          }),
        );
      } else {
        buttons.push(
          btn("Accept", {
            id: `${sid}-accept`,
            onClick: () => {
              const n = readValue();
              if (n === null) return;
              store.acceptSuggestion(kind, s.stage, n);
              ctx.toast("Accepted. It shows up when you make a quote of this kind.");
              ctx.refresh(`${sid}-accept`);
            },
          }),
          btn("Dismiss", {
            variant: "secondary",
            id: `${sid}-dismiss`,
            onClick: () => {
              store.dismissSuggestion(kind, s.stage, s.jobIds.length);
              ctx.refresh(`${sid}-dismiss`);
            },
          }),
        );
      }
      cards.push(
        card(
          [
            h("h3", {}, s.stage),
            h(
              "p",
              { class: "bb-sentence", id: `${sid}-text` },
              sentence(s.stage, s.multiplier, s.jobIds.length, s.clamped),
            ),
            acceptedValue !== undefined
              ? notice(
                  "success",
                  "Accepted",
                  `Quotes of this kind can use x${plainMultiplier(acceptedValue)}.`,
                )
              : null,
            dismissed
              ? notice(
                  "info",
                  "Dismissed",
                  "It will come back when you finish more jobs of this kind.",
                )
              : null,
            dismissed ? null : field.root,
            behind,
            h("div", { class: "bb-stack" }, ...buttons),
          ],
          false,
          "bb-sugcard",
        ),
      );
    }
    const few = result.tooFewJobs
      .map((t) => `${t.stage} (${t.jobCount} ${t.jobCount === 1 ? "job" : "jobs"})`)
      .join(", ");
    sections.push(
      stack([
        h("h2", {}, kind),
        h("p", { class: "bb-help" }, `Based on ${closed.length} finished jobs.`),
        ...cards,
        few ? h("p", { class: "bb-help" }, `Not enough jobs yet for: ${few}.`) : null,
      ]),
    );
  }

  return stack([
    pageHeader(
      "What your past jobs taught you",
      "Nothing changes a quote unless you tap the button on it.",
      { text: "Jobs", hash: "jobs" },
    ),
    sections.length === 0
      ? empty(
          "Nothing to show yet",
          "Finish three jobs of the same kind and a suggestion shows up for each stage.",
        )
      : null,
    ...sections,
  ]);
}
