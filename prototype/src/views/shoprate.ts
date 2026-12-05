import { computeRate, formatCents, plainError } from "../calc";
import { clear, h } from "../ui/dom";
import {
  bigNumber,
  btn,
  card,
  notice,
  pageHeader,
  rows,
  stack,
  textField,
  workingBlock,
  type FieldHandle,
} from "../ui/kit";
import type { Ctx, View } from "../ui/ctx";
import type { RateInputs } from "../types";
import { rateFieldKey } from "./common";

interface Def {
  key: keyof RateInputs;
  id: string;
  label: string;
  prefix?: string;
  suffix?: string;
  help?: string;
}

const DEFS: Def[] = [
  {
    key: "overheadMonthly",
    id: "rate-overhead",
    label: "Overhead each month",
    prefix: "$",
    help: "Rent, power, insurance, tools, software. What the shop costs before you pay yourself.",
  },
  { key: "payYear", id: "rate-pay", label: "Pay you want each year", prefix: "$" },
  {
    key: "helperYear",
    id: "rate-helper",
    label: "Helper wages each year",
    prefix: "$",
    help: "Leave this blank if you work alone.",
  },
  {
    key: "weeks",
    id: "rate-weeks",
    label: "Weeks you work a year",
    help: "Most people take a few weeks off.",
  },
  { key: "hours", id: "rate-hours", label: "Hours you work a week" },
  {
    key: "billable",
    id: "rate-billable",
    label: "Percent of those hours you can bill",
    suffix: "%",
    help: "The rest goes to cleaning, buying wood and quoting. Half is common.",
  },
];

export function shopRateView(ctx: Ctx): View {
  const store = ctx.store;
  const fields = new Map<string, FieldHandle>();
  const result = h("div", { class: "bb-stack", id: "rate-result", "aria-live": "polite" });
  const math = workingBlock(null, "rate-math");

  const update = () => {
    for (const f of fields.values()) f.setError(null);
    clear(result);
    try {
      const r = computeRate(store.state.shop.rate);
      const items: [string, string][] = [
        ["Overhead an hour", formatCents(r.overheadPerHourCents)],
        ["Your pay an hour", formatCents(r.payPerHourCents)],
      ];
      if (r.helperWagesPerHourCents > 0)
        items.splice(1, 0, ["Helper wages an hour", formatCents(r.helperWagesPerHourCents)]);
      items.push(["Billable hours a year", String(Number(r.billableHoursPerYear.toFixed(2)))]);
      result.appendChild(
        card(
          [
            bigNumber(
              "Your shop rate",
              `${formatCents(r.rateCents)}`,
              "an hour. Charge at least this for every hour in the shop.",
              undefined,
              "rate-value",
            ),
            rows(items),
          ],
          true,
        ),
      );
      math.update(r.working);
      math.root.hidden = false;
    } catch (e) {
      const p = plainError(e);
      const target = fields.get(rateFieldKey(p.field) ?? "");
      if (target) {
        target.setError(p.message);
        result.appendChild(notice("info", "Fill in the numbers", "Your shop rate shows up here."));
      } else {
        result.appendChild(notice("error", "That does not work yet", p.message));
      }
      math.update(null);
      math.root.hidden = true;
    }
  };

  const form = h("form", {
    class: "bb-stack",
    id: "rate-form",
    onSubmit: (e) => e.preventDefault(),
  });
  for (const d of DEFS) {
    const f = textField(d.id, d.label, {
      value: store.state.shop.rate[d.key],
      inputmode: "decimal",
      prefix: d.prefix,
      suffix: d.suffix,
      help: d.help,
      onInput: (v) => {
        store.setRateInput(d.key, v);
        update();
      },
    });
    fields.set(d.key, f);
    form.appendChild(f.root);
  }
  update();

  return stack([
    pageHeader("Shop rate", "What one hour in your shop has to earn."),
    result,
    math.root,
    card([h("h2", {}, "Your numbers"), form]),
    btn("Start a quote", {
      block: true,
      id: "rate-next",
      onClick: () => {
        const q = store.createQuote();
        ctx.go(`quote-${q.id}`);
      },
    }),
  ]);
}
