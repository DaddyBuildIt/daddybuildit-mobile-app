import { UNITS, marginFromMarkup, markupFromMargin } from "@benchbook/engine";
import type { FinalRounding, Unit } from "@benchbook/engine";
import { formatCents, num, plainError, quoteFromDraft } from "../calc";
import { clear, h } from "../ui/dom";
import {
  bigNumber,
  btn,
  card,
  choiceRow,
  empty,
  linkBtn,
  notice,
  pageHeader,
  pills,
  rows,
  selectField,
  stack,
  textArea,
  textField,
  workingBlock,
  type FieldHandle,
} from "../ui/kit";
import type { Ctx, View } from "../ui/ctx";
import type { Quote, QuoteDraft } from "../types";
import { formatWhen, plainMultiplier } from "../util";
import { quotePrice, quoteStatus } from "./common";
import { LOST_LABELS, LOST_OPTIONS, SOURCE_OPTIONS } from "../labels";
import type { CustomerSource, LostReason } from "@benchbook/engine";

export function quotesView(ctx: Ctx): View {
  const quotes = Object.values(ctx.store.state.quotes).sort((a, b) =>
    a.updatedAt < b.updatedAt ? 1 : -1,
  );
  const newQuote = btn("New quote", {
    block: true,
    id: "quotes-new",
    onClick: () => {
      const q = ctx.store.createQuote();
      ctx.go(`quote-${q.id}`);
    },
  });
  const list = h("ul", { class: "bb-list", id: "quotes-list" });
  for (const q of quotes) {
    list.appendChild(
      h(
        "li",
        {},
        h(
          "a",
          { class: "bb-listlink", href: `#quote-${q.id}` },
          h("span", { class: "bb-listlink__title" }, q.jobName.trim() || "Untitled job"),
          h(
            "span",
            { class: "bb-listlink__meta" },
            [q.kind, quoteStatus(q)].filter(Boolean).join(" · "),
          ),
          quotePrice(q) ? h("span", { class: "bb-listlink__num" }, quotePrice(q)) : null,
        ),
      ),
    );
  }
  return stack([
    pageHeader("Quotes", "Price a job before you say yes."),
    newQuote,
    quotes.length === 0
      ? empty("No quotes yet", "Start one and the price shows up as you type.")
      : list,
  ]);
}

const ROUNDINGS: [FinalRounding, string][] = [
  ["none", "To the cent"],
  ["dollar", "Up to the next $1"],
  ["five_dollars", "Up to the next $5"],
];

function unitOptions(): [string, string][] {
  return UNITS.map((u) => [u.key, u.pluralLabel] as [string, string]);
}

export function quoteView(ctx: Ctx, id: string): View {
  const q = ctx.store.state.quotes[id];
  if (!q) {
    return stack([
      pageHeader("Quote not found", undefined, { text: "Quotes", hash: "quotes" }),
      notice(
        "warning",
        "That quote is not here",
        "It may have been deleted. Go back to your quotes.",
      ),
    ]);
  }
  return q.draft ? draftView(ctx, q) : lockedView(ctx, q);
}

// ---------------------------------------------------------------------------

function draftView(ctx: Ctx, q: Quote): View {
  const store = ctx.store;
  const d: QuoteDraft = q.draft!;
  const errors = new Map<string, FieldHandle>();
  const save = () => store.commit([`q:${q.id}`]);
  const reg = (key: string, f: FieldHandle) => {
    errors.set(key, f);
    return f.root;
  };

  // The sticky readout and the numbers.
  const readoutValue = h("span", { class: "bb-readout__value", id: "q-price" }, "$0.00");
  const readout = h(
    "div",
    { class: "bb-readout", id: "q-readout", role: "status" },
    h("span", { class: "bb-readout__label" }, "Price to charge"),
    readoutValue,
  );
  const summary = h("div", { id: "q-summary" });
  const problem = h("div", { id: "q-problem" });
  const math = workingBlock(null, "q-math");

  const recalc = () => {
    for (const f of errors.values()) f.setError(null);
    clear(problem);
    clear(summary);
    const rate = store.rate();
    if (!rate) {
      readoutValue.textContent = "Set your rate";
      problem.appendChild(
        notice(
          "warning",
          "Set your shop rate first",
          h("a", { href: "#shoprate", id: "q-rate-link" }, "Open the shop rate"),
        ),
      );
      math.update(null);
      return;
    }
    try {
      const { result } = quoteFromDraft(d, rate.rateCents);
      readoutValue.textContent = formatCents(result.priceCents);
      const items: [string, string][] = [
        ["Materials", formatCents(result.materialsSubtotalCents)],
        ["Labour", formatCents(result.labourSubtotalCents)],
        ["Extras", formatCents(result.extrasSubtotalCents)],
        ["Your cost", formatCents(result.costCents)],
        ["Profit", formatCents(result.profitCents)],
        [
          "Margin and markup",
          `${result.trueMarginPercent === null ? "-" : result.trueMarginPercent.toFixed(1)}% and ${result.trueMarkupPercent === null ? "-" : result.trueMarkupPercent.toFixed(1)}%`,
        ],
      ];
      if (result.depositCents !== null) {
        items.push(["Deposit to ask for", formatCents(result.depositCents)]);
        items.push(["Left to pay later", formatCents(result.balanceCents ?? 0)]);
      }
      summary.appendChild(
        card([
          h("h2", {}, "The price"),
          bigNumber("Price to charge", formatCents(result.priceCents)),
          rows(items, "q-rows"),
        ]),
      );
      math.update(result.working);
    } catch (e) {
      const p = plainError(e);
      readoutValue.textContent = "-";
      const target = errors.get(p.field ?? "") ?? errors.get(alias(p.field));
      if (target) target.setError(p.message);
      else problem.appendChild(notice("error", "This quote does not add up yet", p.message));
      math.update(null);
    }
  };

  // Basics
  const nameField = textField("q-name", "Job name", {
    value: q.jobName,
    maxlength: 120,
    placeholder: "Walnut dining table",
    onInput: (v) => {
      q.jobName = v;
      save();
    },
  });
  const kindField = selectField(
    "q-kind",
    "Kind of job",
    store.state.shop.kinds.map((k) => [k, k] as [string, string]),
    q.kind,
    (v) => {
      q.kind = v;
      save();
      ctx.refresh("q-kind");
    },
    "You can change this list in More.",
  );
  const descField = textArea("q-desc", "Short description", {
    value: q.description,
    rows: 3,
    help: "Your customer sees this.",
    onInput: (v) => {
      q.description = v;
      save();
    },
  });

  // Materials
  const materials = h("div", { class: "bb-stack", id: "q-materials" });
  d.materials.forEach((m, i) => {
    const pre = `q-m${i}`;
    const line = h(
      "fieldset",
      { class: "bb-line" },
      h("legend", {}, `Material ${i + 1}`),
      reg(
        `materials[${i}].name`,
        textField(`${pre}-name`, "What it is", {
          value: m.name,
          maxlength: 80,
          placeholder: "8/4 walnut",
          onInput: (v) => {
            m.name = v;
            save();
            recalc();
          },
        }),
      ),
      h(
        "div",
        { class: "bb-two" },
        reg(
          `materials[${i}].quantity`,
          textField(`${pre}-qty`, "How much", {
            value: m.qty,
            inputmode: "decimal",
            onInput: (v) => {
              m.qty = v;
              save();
              recalc();
            },
          }),
        ),
        reg(
          `materials[${i}].unit`,
          selectField(`${pre}-unit`, "Unit", unitOptions(), m.unit, (v) => {
            m.unit = v as Unit;
            save();
            recalc();
          }),
        ),
      ),
      h(
        "div",
        { class: "bb-two" },
        reg(
          `materials[${i}].unitCostCents`,
          textField(`${pre}-cost`, "Cost of one unit", {
            value: m.cost,
            inputmode: "decimal",
            prefix: "$",
            onInput: (v) => {
              m.cost = v;
              save();
              recalc();
            },
          }),
        ),
        reg(
          `materials[${i}].wastePercent`,
          textField(`${pre}-waste`, "Waste", {
            value: m.waste,
            inputmode: "decimal",
            suffix: "%",
            help: "Offcuts and mistakes.",
            onInput: (v) => {
              m.waste = v;
              save();
              recalc();
            },
          }),
        ),
      ),
      btn("Remove this material", {
        variant: "quiet",
        id: `${pre}-remove`,
        onClick: () => {
          d.materials.splice(i, 1);
          save();
          ctx.refresh("q-add-material");
        },
      }),
    );
    materials.appendChild(line);
  });

  // Labour
  const stageOptions = (current: string): [string, string][] => {
    const list = [...store.state.shop.stages];
    if (current && !list.includes(current)) list.push(current);
    return list.map((s) => [s, s] as [string, string]);
  };
  const labour = h("div", { class: "bb-stack", id: "q-labour" });
  d.labour.forEach((l, i) => {
    const pre = `q-l${i}`;
    labour.appendChild(
      h(
        "fieldset",
        { class: "bb-line" },
        h("legend", {}, `Labour ${i + 1}`),
        reg(
          `labour[${i}].stage`,
          selectField(`${pre}-stage`, "Stage", stageOptions(l.stage), l.stage, (v) => {
            l.stage = v;
            save();
            recalc();
          }),
        ),
        h(
          "div",
          { class: "bb-two" },
          reg(
            `labour[${i}].hours`,
            textField(`${pre}-hours`, "Hours", {
              value: l.hours,
              inputmode: "numeric",
              onInput: (v) => {
                l.hours = v;
                save();
                recalc();
              },
            }),
          ),
          reg(
            `labour[${i}].minutes`,
            textField(`${pre}-minutes`, "Minutes", {
              value: l.minutes,
              inputmode: "numeric",
              onInput: (v) => {
                l.minutes = v;
                save();
                recalc();
              },
            }),
          ),
        ),
        btn("Remove this labour", {
          variant: "quiet",
          id: `${pre}-remove`,
          onClick: () => {
            d.labour.splice(i, 1);
            save();
            ctx.refresh("q-add-labour");
          },
        }),
      ),
    );
  });

  // Extras
  const extras = h("div", { class: "bb-stack", id: "q-extras" });
  d.extras.forEach((x, i) => {
    const pre = `q-x${i}`;
    extras.appendChild(
      h(
        "fieldset",
        { class: "bb-line" },
        h("legend", {}, `Extra ${i + 1}`),
        reg(
          `extras[${i}].name`,
          textField(`${pre}-name`, "What it is", {
            value: x.name,
            maxlength: 80,
            placeholder: "Delivery",
            onInput: (v) => {
              x.name = v;
              save();
              recalc();
            },
          }),
        ),
        reg(
          `extras[${i}].amountCents`,
          textField(`${pre}-amount`, "Amount", {
            value: x.amount,
            inputmode: "decimal",
            prefix: "$",
            onInput: (v) => {
              x.amount = v;
              save();
              recalc();
            },
          }),
        ),
        btn("Remove this extra", {
          variant: "quiet",
          id: `${pre}-remove`,
          onClick: () => {
            d.extras.splice(i, 1);
            save();
            ctx.refresh("q-add-extra");
          },
        }),
      ),
    );
  });

  // Price settings
  const marginField = textField("q-margin", "Margin", {
    value: d.margin,
    inputmode: "decimal",
    suffix: "%",
    help: "The share of the price you keep as profit.",
    onInput: (v) => {
      d.margin = v;
      try {
        markupField.control.value = String(markupFromMargin(num(v, "marginPercent")));
      } catch {
        markupField.control.value = "";
      }
      save();
      recalc();
    },
  });
  let markup0 = "";
  try {
    markup0 = String(markupFromMargin(num(d.margin, "marginPercent")));
  } catch {
    markup0 = "";
  }
  const markupField: FieldHandle = textField("q-markup", "Same thing as markup", {
    value: markup0,
    inputmode: "decimal",
    suffix: "%",
    help: "The share you add on top of your cost. Change either one.",
    onInput: (v) => {
      try {
        d.margin = String(marginFromMarkup(num(v, "markupPercent")));
        marginField.control.value = d.margin;
      } catch {
        /* wait until it is a number */
      }
      save();
      recalc();
    },
  });
  errors.set("marginPercent", marginField);
  const depositField = textField("q-deposit", "Deposit", {
    value: d.deposit,
    inputmode: "decimal",
    suffix: "%",
    help: "Leave blank for no deposit.",
    onInput: (v) => {
      d.deposit = v;
      save();
      recalc();
    },
  });
  errors.set("depositPercent", depositField);
  const roundingGroup = pills(
    "q-rounding",
    "Round the price",
    ROUNDINGS.map(([v, t]) => [v, t] as [string, string]),
    d.rounding,
    (v) => {
      d.rounding = v as FinalRounding;
      save();
      recalc();
    },
  );

  const includes = textArea("q-includes", "What is included", {
    value: d.includes,
    rows: 4,
    help: "One line each. Your customer sees these. Leave blank to list your materials by name.",
    onInput: (v) => {
      d.includes = v;
      save();
    },
  });

  // What past jobs taught
  const taught = pastJobsCard();
  function pastJobsCard(): HTMLElement | null {
    const accepted = store.state.misc.accepted[q.kind] ?? {};
    const stages = Object.keys(accepted);
    if (stages.length === 0 && !d.taught) return null;
    const lines = stages.map((s) => `${s} x${plainMultiplier(accepted[s]!)}`).join(", ");
    return card([
      h("h2", {}, "What your past jobs taught you"),
      h(
        "p",
        {},
        d.taught
          ? d.taughtNote
          : `For ${q.kind || "this kind of job"}, you accepted: ${lines}. Tap the button to change the hours in this quote. Nothing changes until you do.`,
      ),
      d.taught
        ? notice(
            "success",
            "Applied",
            "The hours above already use what you accepted. Change any of them if you like.",
          )
        : btn("Use what your past jobs taught you", {
            block: true,
            id: "q-use-taught",
            onClick: () => {
              try {
                store.applyTaughtToQuote(q.id);
              } catch (e) {
                ctx.toast(plainError(e).message);
                return;
              }
              ctx.refresh("q-taught-note");
            },
          }),
    ]);
  }

  const lockButton = btn("Lock this quote", {
    block: true,
    id: "q-lock",
    onClick: async () => {
      const rate = store.rate();
      if (!rate) {
        ctx.toast("Set your shop rate first.");
        return;
      }
      try {
        quoteFromDraft(d, rate.rateCents);
      } catch (e) {
        recalc();
        ctx.toast(plainError(e).message);
        return;
      }
      lockButton.disabled = true;
      try {
        await store.lockQuote(q.id);
      } catch {
        ctx.toast("The quote could not be locked on this phone. Try again.");
        lockButton.disabled = false;
        return;
      }
      ctx.refresh("q-locked-title");
    },
  });

  const view = stack([
    pageHeader(
      q.jobName.trim() || "New quote",
      q.versions.length > 0
        ? `Version ${q.versions.length + 1}, a draft`
        : "A draft. It saves as you type.",
      { text: "Quotes", hash: "quotes" },
    ),
    readout,
    problem,
    card([
      h("h2", {}, "The job"),
      nameField.root,
      kindField.root,
      descField.root,
      sourceRow(ctx, q),
    ]),
    card([
      h("h2", {}, "Materials"),
      materials,
      btn("Add a material", {
        variant: "secondary",
        block: true,
        id: "q-add-material",
        onClick: () => {
          d.materials.push({
            id: `m${Date.now().toString(36)}${d.materials.length}`,
            name: "",
            qty: "1",
            unit: "each",
            cost: "",
            waste: "0",
          });
          save();
          ctx.refresh(`q-m${d.materials.length - 1}-name`);
        },
      }),
    ]),
    card([
      h("h2", {}, "Labour by stage"),
      labour,
      btn("Add labour", {
        variant: "secondary",
        block: true,
        id: "q-add-labour",
        onClick: () => {
          d.labour.push({
            id: `l${Date.now().toString(36)}${d.labour.length}`,
            stage: store.state.shop.stages[0] ?? "Work",
            hours: "1",
            minutes: "0",
          });
          save();
          ctx.refresh(`q-l${d.labour.length - 1}-stage`);
        },
      }),
    ]),
    card([
      h("h2", {}, "Extras"),
      extras,
      btn("Add an extra", {
        variant: "secondary",
        block: true,
        id: "q-add-extra",
        onClick: () => {
          d.extras.push({
            id: `e${Date.now().toString(36)}${d.extras.length}`,
            name: "",
            amount: "",
          });
          save();
          ctx.refresh(`q-x${d.extras.length - 1}-name`);
        },
      }),
    ]),
    taught,
    card([
      h("h2", {}, "Margin and rounding"),
      marginField.root,
      markupField.root,
      roundingGroup,
      depositField.root,
    ]),
    card([h("h2", {}, "What your customer sees"), includes.root]),
    summary,
    math.root,
    lockButton,
    h(
      "p",
      { class: "bb-help" },
      "Locking freezes this version so it can never change. You can still start a new version.",
    ),
    btn("Delete this quote", {
      variant: "quiet",
      id: "q-delete",
      onClick: async () => {
        const yes = await ctx.confirm({
          title: "Delete this quote?",
          message: "It will be gone for good. Export first if you want a copy.",
          confirmLabel: "Delete the quote",
          danger: true,
        });
        if (!yes) return;
        store.deleteQuote(q.id);
        ctx.go("quotes");
      },
    }),
  ]);
  if (taught) taught.id = "q-taught-note";
  recalc();
  return view;
}

function alias(field: string | undefined): string {
  if (!field) return "";
  if (field.endsWith(".minutes")) return field.replace(".minutes", ".hours");
  return field;
}

// ---------------------------------------------------------------------------

/** "Where did they come from?" One optional tap, with a way to clear it. */
function sourceRow(ctx: Ctx, q: Quote): HTMLElement {
  return choiceRow<CustomerSource>(
    "q-source",
    "Where did they come from?",
    SOURCE_OPTIONS,
    q.customerSource ?? null,
    (v) => ctx.store.setCustomerSource(q.id, v),
    "Optional. Only you see this.",
  );
}

/** What the customer's "no" looks like once it is saved. */
function lostCard(ctx: Ctx, q: Quote): HTMLElement {
  return card([
    h("h2", {}, "The customer said no"),
    rows(
      [
        ["Said no", formatWhen(q.lostAt!)],
        ["Why", q.lostReason ? LOST_LABELS[q.lostReason] : "No reason given"],
      ],
      "q-lost-rows",
    ),
    btn("Back to waiting", {
      variant: "secondary",
      block: true,
      id: "q-reopen",
      onClick: () => {
        ctx.store.reopenLost(q.id);
        ctx.refresh("q-lost-start");
      },
    }),
  ]);
}

/** The button and the small panel behind it. Nothing is chosen until the maker taps. */
function lostStart(ctx: Ctx, q: Quote): HTMLElement[] {
  let reason: LostReason | null = null;
  const panel = card(
    [
      choiceRow<LostReason>(
        "q-lost-reason",
        "Why did they say no?",
        LOST_OPTIONS,
        null,
        (v) => {
          reason = v;
        },
        "Optional. You can skip this.",
      ),
      btn("Mark as lost", {
        block: true,
        id: "q-lost-save",
        onClick: () => {
          if (ctx.store.markLost(q.id, reason)) ctx.refresh("q-status");
        },
      }),
      btn("Cancel", {
        variant: "quiet",
        id: "q-lost-cancel",
        onClick: () => {
          panel.hidden = true;
          start.focus();
        },
      }),
    ],
    false,
  );
  panel.id = "q-lost-panel";
  panel.hidden = true;
  const start = btn("The customer said no", {
    variant: "secondary",
    block: true,
    id: "q-lost-start",
    onClick: () => {
      panel.hidden = false;
      start.setAttribute("aria-expanded", "true");
      panel.scrollIntoView?.({ block: "nearest" });
    },
  });
  start.setAttribute("aria-expanded", "false");
  return [start, panel];
}

function lockedView(ctx: Ctx, q: Quote): View {
  const store = ctx.store;
  const v = q.versions[q.versions.length - 1]!;
  const math = workingBlock(v.result.working, "q-math");
  const actions: HTMLElement[] = [];
  actions.push(
    linkBtn("Customer view", `customer-${q.id}`, {
      variant: "secondary",
      block: true,
      id: "q-customer",
    }),
  );
  if (!q.approvedAt) {
    actions.unshift(
      btn("Mark as approved", {
        block: true,
        id: "q-approve",
        onClick: () => {
          store.approveQuote(q.id);
          ctx.refresh("q-start-job");
        },
      }),
    );
  } else if (!q.jobId) {
    actions.unshift(
      btn("Start the job", {
        block: true,
        id: "q-start-job",
        onClick: () => {
          const job = store.startJob(q.id);
          if (job) ctx.go(`job-${job.id}`);
        },
      }),
    );
  } else {
    actions.unshift(linkBtn("Open the job", `job-${q.jobId}`, { block: true, id: "q-open-job" }));
  }
  if (!q.approvedAt && !q.jobId && !q.lostAt) actions.push(...lostStart(ctx, q));
  if (!q.jobId) {
    actions.push(
      btn(`Edit (starts version ${v.n + 1})`, {
        variant: "secondary",
        block: true,
        id: "q-edit",
        onClick: () => {
          store.editLocked(q.id);
          ctx.refresh("q-name");
        },
      }),
    );
  }
  const items: [string, string][] = [
    ["Version", String(v.n)],
    ["Locked", formatWhen(v.lockedAt)],
    ["Fingerprint", v.fingerprint.slice(0, 16)],
    ["Engine version", v.engineVersion],
  ];
  if (q.approvedAt) items.push(["Approved", formatWhen(q.approvedAt)]);
  return stack([
    h(
      "header",
      { class: "bb-header" },
      h("a", { class: "bb-header__back", href: "#quotes" }, "‹ Quotes"),
      h("h1", { id: "q-locked-title", tabindex: "-1" }, q.jobName.trim() || "Untitled job"),
      h("p", { class: "bb-header__sub", id: "q-status" }, quoteStatus(q)),
    ),
    card(
      [
        bigNumber(
          "Price",
          formatCents(v.result.priceCents),
          v.result.depositCents !== null
            ? `Deposit to ask for: ${formatCents(v.result.depositCents)}`
            : "No deposit",
          undefined,
          "q-locked-price",
        ),
      ],
      true,
    ),
    stack(actions),
    q.lostAt ? lostCard(ctx, q) : null,
    card([sourceRow(ctx, q)]),
    card([
      h("h2", {}, "This version"),
      rows(items, "q-version-rows"),
      h(
        "p",
        { class: "bb-help" },
        "A locked version never changes. The fingerprint changes if any number in it does.",
      ),
    ]),
    math.root,
    notice(
      "info",
      null,
      "There is no real link or email in this version. The customer view shows you what your customer would see.",
    ),
    q.jobId
      ? null
      : btn("Delete this quote", {
          variant: "quiet",
          id: "q-delete",
          onClick: async () => {
            const yes = await ctx.confirm({
              title: "Delete this quote?",
              message: "It will be gone for good. Export first if you want a copy.",
              confirmLabel: "Delete the quote",
              danger: true,
            });
            if (!yes) return;
            store.deleteQuote(q.id);
            ctx.go("quotes");
          },
        }),
  ]);
}

export function customerView(ctx: Ctx, id: string): View {
  const q = ctx.store.state.quotes[id];
  const v = q
    ? (q.versions.find((x) => x.n === q.approvedVersion) ?? q.versions[q.versions.length - 1])
    : undefined;
  if (!q || !v) {
    return stack([
      pageHeader("Customer view", undefined, { text: "Quotes", hash: "quotes" }),
      notice("warning", "Lock the quote first", "The customer view shows a locked version."),
    ]);
  }
  const copy = v.customer;
  const sheet = h(
    "article",
    { class: "bb-customer", id: "customer-sheet" },
    h("p", { class: "bb-eyebrow" }, "Your quote"),
    h("h2", { id: "customer-title" }, copy.jobName),
    copy.description ? h("p", {}, copy.description) : null,
    bigNumber("Price", formatCents(v.result.priceCents), undefined, undefined, "customer-price"),
    v.result.depositCents !== null
      ? rows([["Deposit due to start", formatCents(v.result.depositCents)]], "customer-deposit")
      : null,
    copy.included.length > 0
      ? h(
          "div",
          {},
          h("h3", {}, "What is included"),
          h(
            "ul",
            { class: "bb-bullets", id: "customer-included" },
            ...copy.included.map((t) => h("li", {}, t)),
          ),
        )
      : null,
  );
  const approve = q.approvedAt
    ? notice("success", "Approved", `Marked as approved on ${formatWhen(q.approvedAt)}.`)
    : btn("Mark as approved", {
        block: true,
        id: "customer-approve",
        onClick: () => {
          ctx.store.approveQuote(q.id);
          ctx.go(`quote-${q.id}`);
        },
      });
  return stack([
    pageHeader("Customer view", "This is the cleaned copy your customer would see.", {
      text: "Back to the quote",
      hash: `quote-${q.id}`,
    }),
    sheet,
    approve,
    notice(
      "info",
      null,
      "There is no real link or email in this version. When your customer says yes, mark it as approved here.",
    ),
  ]);
}
