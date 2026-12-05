import {
  computeJobCloseout,
  formatCents,
  money,
  num,
  plainError,
  secondsByStage,
  quotedMinutes,
  sumCents,
  totalSeconds,
  whole,
  dollarsText,
  type JobCloseoutView,
} from "../calc";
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
  textField,
  workingBlock,
} from "../ui/kit";
import type { Ctx, View } from "../ui/ctx";
import type { Job } from "../types";
import { clockText, describeSeconds, formatDay, formatWhen, todayText } from "../util";
import { jobStages, minutesText, signed } from "./common";
import { jobRanOver } from "../numbers";
import { OVER_LABELS, OVER_OPTIONS } from "../labels";
import type { OverReason } from "@benchbook/engine";

export function jobsView(ctx: Ctx): View {
  const jobs = Object.values(ctx.store.state.jobs).sort((a, b) =>
    a.startedAt < b.startedAt ? 1 : -1,
  );
  const open = jobs.filter((j) => j.status === "open");
  const closed = jobs.filter((j) => j.status === "closed");
  const list = (items: Job[], id: string) => {
    const ul = h("ul", { class: "bb-list", id });
    for (const j of items) {
      ul.appendChild(
        h(
          "li",
          {},
          h(
            "a",
            { class: "bb-listlink", href: `#job-${j.id}` },
            h("span", { class: "bb-listlink__title" }, j.name),
            h(
              "span",
              { class: "bb-listlink__meta" },
              `${j.kind} · ${describeSeconds(totalSeconds(j))} logged`,
            ),
            h(
              "span",
              { class: "bb-listlink__num" },
              formatCents(j.closeout?.priceCents ?? j.quotedPriceCents),
            ),
          ),
        ),
      );
    }
    return ul;
  };
  return stack([
    pageHeader("Jobs", "Jobs you have started, and the ones you have finished."),
    open.length === 0 && closed.length === 0
      ? empty(
          "No jobs yet",
          "When a customer says yes, mark the quote as approved and start the job.",
          linkBtn("See your quotes", "quotes", { id: "jobs-to-quotes" }),
        )
      : null,
    open.length > 0 ? stack([h("h2", {}, "In progress"), list(open, "jobs-open")]) : null,
    closed.length > 0 ? stack([h("h2", {}, "Finished"), list(closed, "jobs-closed")]) : null,
    linkBtn("What your past jobs taught you", "suggestions", {
      variant: "secondary",
      block: true,
      id: "jobs-suggestions",
    }),
  ]);
}

function stageTable(job: Job): HTMLElement {
  const quoted = quotedMinutes(job);
  const actual = secondsByStage(job);
  const stages = [...Object.keys(quoted)];
  for (const s of Object.keys(actual)) if (!stages.includes(s)) stages.push(s);
  if (stages.length === 0) return h("p", { class: "bb-help" }, "No stages yet.");
  const table = h(
    "table",
    { class: "bb-table", id: "job-stages" },
    h(
      "thead",
      {},
      h(
        "tr",
        {},
        h("th", { scope: "col" }, "Stage"),
        h("th", { scope: "col" }, "Quoted"),
        h("th", { scope: "col" }, "So far"),
      ),
    ),
  );
  const body = h("tbody");
  for (const s of stages) {
    body.appendChild(
      h(
        "tr",
        {},
        h("th", { scope: "row" }, s),
        h("td", {}, s in quoted ? minutesText(quoted[s]!) : "-"),
        h("td", {}, minutesText((actual[s] ?? 0) / 60)),
      ),
    );
  }
  table.appendChild(body);
  return table;
}

export function jobView(ctx: Ctx, id: string): View {
  const store = ctx.store;
  const job = store.state.jobs[id];
  if (!job) {
    return stack([
      pageHeader("Job not found", undefined, { text: "Jobs", hash: "jobs" }),
      notice("warning", "That job is not here", "It may have been deleted."),
    ]);
  }
  const rate = store.rate();
  const sections: (HTMLElement | null)[] = [
    h(
      "header",
      { class: "bb-header" },
      h("a", { class: "bb-header__back", href: "#jobs" }, "‹ Jobs"),
      h("h1", { id: "page-title", tabindex: "-1" }, job.name),
      h(
        "p",
        { class: "bb-header__sub" },
        `${job.kind} · ${job.status === "closed" ? "Finished" : "In progress"}`,
      ),
    ),
  ];

  if (job.status === "open") {
    sections.push(timerCard(ctx, job));
  }
  sections.push(
    card([
      h("h2", {}, "Quoted against actual"),
      stageTable(job),
      rows(
        [
          ["Quoted price", formatCents(job.quotedPriceCents)],
          ["Time logged", describeSeconds(totalSeconds(job))],
          [
            "Materials logged",
            formatCents(sumCents(job.expenses.filter((e) => e.type === "materials"))),
          ],
          [
            "Other costs logged",
            formatCents(sumCents(job.expenses.filter((e) => e.type === "other"))),
          ],
        ],
        "job-summary",
      ),
    ]),
  );
  if (job.status === "open") {
    sections.push(addTimeCard(ctx, job), expenseCard(ctx, job), depositCard(ctx, job));
    sections.push(
      linkBtn("Finish this job", `finish-${job.id}`, { block: true, id: "job-finish" }),
    );
  } else if (job.closeout && rate) {
    const c = job.closeout;
    const view = computeJobCloseout(job, c.priceCents, c.feePercent, c.rate);
    sections.push(closeoutBlock(view, job, c.priceCents, c.feePercent));
    sections.push(notice("success", "Finished", `Closed on ${formatWhen(c.closedAt)}.`));
    if (jobRanOver(job)) {
      sections.push(
        card([
          h("h2", {}, "Why it ran over"),
          rows(
            [["Reason", c.overReason ? OVER_LABELS[c.overReason] : "No reason given"]],
            "job-over-reason",
          ),
        ]),
      );
    }
    sections.push(logLists(ctx, job, false));
  }
  if (job.status === "open") sections.push(logLists(ctx, job, true));
  return stack(sections);
}

function timerCard(ctx: Ctx, job: Job): HTMLElement {
  const store = ctx.store;
  const timer = store.state.misc.timer;
  const stages = jobStages(job, store.state.shop.stages);
  const runningHere = timer && timer.jobId === job.id;
  const body: (HTMLElement | null)[] = [h("h2", {}, "Timer")];
  if (runningHere) {
    const clockEl = h(
      "div",
      { class: "bb-big__value", id: "timer-clock", role: "timer" },
      clockText((ctx.now().getTime() - new Date(timer.startedAt).getTime()) / 1000),
    );
    ctx.every(() => {
      clockEl.textContent = clockText(
        (ctx.now().getTime() - new Date(timer.startedAt).getTime()) / 1000,
      );
    });
    body.push(
      h(
        "div",
        { class: "bb-big" },
        h("div", { class: "bb-big__label" }, `Running: ${timer.stage}`),
        clockEl,
        h("div", { class: "bb-big__note" }, `Started ${formatWhen(timer.startedAt)}`),
      ),
      btn("Stop the timer", {
        block: true,
        id: "timer-stop",
        onClick: () => {
          store.stopTimer();
          ctx.toast("Time added.");
          ctx.refresh("timer-start");
        },
      }),
    );
  } else if (timer) {
    const other = store.state.jobs[timer.jobId];
    body.push(
      notice(
        "warning",
        "A timer is already running",
        `It is on ${other ? other.name : "another job"}. Stop it first, then start one here.`,
      ),
      linkBtn("Go to the running timer", "today", {
        variant: "secondary",
        block: true,
        id: "timer-goto",
      }),
    );
  } else {
    let stage = stages[0] ?? "Work";
    body.push(
      pills(
        "timer-stage",
        "Which stage are you on?",
        stages.map((s) => [s, s] as [string, string]),
        stage,
        (v) => {
          stage = v;
        },
      ),
      btn("Start the timer", {
        block: true,
        id: "timer-start",
        onClick: () => {
          store.startTimer(job.id, stage);
          ctx.refresh("timer-stop");
        },
      }),
    );
  }
  return card(body, true);
}

function addTimeCard(ctx: Ctx, job: Job): HTMLElement {
  const store = ctx.store;
  const stages = jobStages(job, store.state.shop.stages);
  let stage = stages[0] ?? "Work";
  let hours = "";
  let minutes = "";
  let date = todayText(ctx.now());
  let note = "";
  const stageField = selectField(
    "job-add-stage",
    "Stage",
    stages.map((s) => [s, s] as [string, string]),
    stage,
    (v) => (stage = v),
  );
  const hoursField = textField("job-add-hours", "Hours", {
    inputmode: "numeric",
    onInput: (v) => (hours = v),
  });
  const minutesField = textField("job-add-minutes", "Minutes", {
    inputmode: "numeric",
    onInput: (v) => (minutes = v),
  });
  const dateField = textField("job-add-date", "Day", {
    type: "date",
    value: date,
    onInput: (v) => (date = v),
  });
  const noteField = textField("job-add-note", "Note (optional)", {
    maxlength: 120,
    onInput: (v) => (note = v),
  });
  const form = h(
    "form",
    {
      class: "bb-stack",
      id: "job-add-form",
      onSubmit: (e) => {
        e.preventDefault();
        hoursField.setError(null);
        try {
          const secs = (whole(hours, "hours") * 60 + whole(minutes, "minutes")) * 60;
          if (secs <= 0) {
            hoursField.setError("Type the hours or minutes you worked.");
            return;
          }
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            dateField.setError("Pick a day.");
            return;
          }
          store.addTime(job.id, stage, secs, date, note);
          ctx.toast("Time added.");
          ctx.refresh("job-add-hours");
        } catch (err) {
          hoursField.setError(plainError(err).message);
        }
      },
    },
    stageField.root,
    h("div", { class: "bb-two" }, hoursField.root, minutesField.root),
    dateField.root,
    noteField.root,
    btn("Add time", { type: "submit", block: true, id: "job-add-submit" }),
  );
  return card([h("h2", {}, "Add time by hand"), form]);
}

function expenseCard(ctx: Ctx, job: Job): HTMLElement {
  const store = ctx.store;
  let what = "";
  let amount = "";
  let type: "materials" | "other" = "materials";
  const whatField = textField("job-x-what", "What was it for?", {
    maxlength: 100,
    onInput: (v) => (what = v),
  });
  const amountField = textField("job-x-amount", "Amount", {
    inputmode: "decimal",
    prefix: "$",
    onInput: (v) => (amount = v),
  });
  const typeGroup = pills(
    "job-x-type",
    "Is it materials?",
    [
      ["materials", "Materials"],
      ["other", "Something else"],
    ],
    type,
    (v) => (type = v as "materials" | "other"),
  );
  const form = h(
    "form",
    {
      class: "bb-stack",
      id: "job-x-form",
      onSubmit: (e) => {
        e.preventDefault();
        amountField.setError(null);
        try {
          const cents = money(amount, "amount");
          store.addExpense(job.id, what, cents, type, todayText(ctx.now()));
          ctx.toast("Expense added.");
          ctx.refresh("job-x-what");
        } catch (err) {
          amountField.setError(plainError(err).message);
        }
      },
    },
    whatField.root,
    amountField.root,
    typeGroup,
    btn("Add expense", { type: "submit", block: true, id: "job-x-submit" }),
  );
  return card([h("h2", {}, "Expenses"), form]);
}

function depositCard(ctx: Ctx, job: Job): HTMLElement {
  const store = ctx.store;
  let amount =
    job.depositDueCents !== null && job.deposits.length === 0
      ? dollarsText(job.depositDueCents)
      : "";
  let date = todayText(ctx.now());
  const amountField = textField("job-dep-amount", "Amount received", {
    inputmode: "decimal",
    prefix: "$",
    value: amount,
    onInput: (v) => (amount = v),
  });
  const dateField = textField("job-dep-date", "Day received", {
    type: "date",
    value: date,
    onInput: (v) => (date = v),
  });
  const form = h(
    "form",
    {
      class: "bb-stack",
      id: "job-dep-form",
      onSubmit: (e) => {
        e.preventDefault();
        amountField.setError(null);
        try {
          const cents = money(amount, "amount");
          if (cents <= 0) {
            amountField.setError("Type the amount you were paid.");
            return;
          }
          store.addDeposit(job.id, cents, date);
          ctx.toast("Deposit saved.");
          ctx.refresh("job-dep-amount");
        } catch (err) {
          amountField.setError(plainError(err).message);
        }
      },
    },
    amountField.root,
    dateField.root,
    btn("Mark deposit received", { type: "submit", block: true, id: "job-dep-submit" }),
  );
  const asked =
    job.depositDueCents !== null
      ? `The quote asked for ${formatCents(job.depositDueCents)}.`
      : "The quote had no deposit.";
  return card([h("h2", {}, "Deposit"), h("p", { class: "bb-help" }, asked), form]);
}

function logLists(ctx: Ctx, job: Job, canRemove: boolean): HTMLElement {
  const store = ctx.store;
  const out: (HTMLElement | null)[] = [];
  const item = (text: string, meta: string, onRemove: () => void, removeLabel: string) =>
    h(
      "li",
      { class: "bb-logrow" },
      h("div", {}, h("strong", {}, text), h("div", { class: "bb-help" }, meta)),
      canRemove ? btn("Remove", { variant: "quiet", label: removeLabel, onClick: onRemove }) : null,
    );
  if (job.entries.length > 0) {
    const ul = h("ul", { class: "bb-list", id: "job-entries" });
    for (const e of [...job.entries].reverse()) {
      ul.appendChild(
        item(
          `${e.stage}: ${describeSeconds(e.seconds)}`,
          `${formatDay(e.date)}${e.note ? ` · ${e.note}` : ""}${e.source === "timer" ? " · timer" : ""}`,
          () => {
            store.removeEntry(job.id, e.id);
            ctx.refresh();
          },
          `Remove time entry for ${e.stage}`,
        ),
      );
    }
    out.push(h("div", {}, h("h2", {}, "Time logged"), ul));
  }
  if (job.expenses.length > 0) {
    const ul = h("ul", { class: "bb-list", id: "job-expenses" });
    for (const e of job.expenses) {
      ul.appendChild(
        item(
          `${e.what}: ${formatCents(e.cents)}`,
          `${e.type === "materials" ? "Materials" : "Other"} · ${formatDay(e.date)}`,
          () => {
            store.removeExpense(job.id, e.id);
            ctx.refresh();
          },
          `Remove expense ${e.what}`,
        ),
      );
    }
    out.push(h("div", {}, h("h2", {}, "Spent"), ul));
  }
  if (job.deposits.length > 0) {
    const ul = h("ul", { class: "bb-list", id: "job-deposits" });
    for (const e of job.deposits) {
      ul.appendChild(
        item(
          `Deposit: ${formatCents(e.cents)}`,
          `Received ${formatDay(e.date)}`,
          () => {
            store.removeDeposit(job.id, e.id);
            ctx.refresh();
          },
          "Remove this deposit",
        ),
      );
    }
    out.push(h("div", {}, h("h2", {}, "Deposits"), ul));
  }
  return stack(out);
}

/** The close-out as plain words: what it paid, quoted against actual, the job check. */
export function closeoutBlock(
  view: JobCloseoutView,
  job: Job,
  priceCents: number,
  feePercent: number,
): HTMLElement {
  const c = view.closeout;
  const parts: HTMLElement[] = [];
  if (view.check) {
    const k = view.check;
    const tone =
      k.gapPerHourCents !== null ? (k.gapPerHourCents >= 0 ? "good" : "warn") : undefined;
    const lines: string[] = [];
    if (k.wantedPayPerHourCents !== null) {
      lines.push(
        `You wanted ${formatCents(k.wantedPayPerHourCents)} an hour for yourself after overhead.`,
      );
    }
    parts.push(
      card(
        [
          bigNumber(
            "What this job really paid",
            formatCents(k.leftOverPerHourCents),
            `an hour, after the card fee, materials, other costs and overhead. ${lines.join(" ")}`.trim(),
            tone,
            "co-paid",
          ),
          rows(
            [
              ["Price charged", formatCents(priceCents)],
              [`Card fee (${feePercent}%)`, formatCents(k.feesCents)],
              ["Materials", formatCents(k.materialsCents)],
              ["Other costs", formatCents(k.otherCostsCents)],
              ["Overhead for the job", formatCents(k.overheadCents)],
              ["Left over for you", formatCents(k.leftOverCents)],
              ["Hours worked", String(Number(k.hours.toFixed(2)))],
              ["An hour before overhead", formatCents(k.beforeOverheadPerHourCents)],
            ],
            "co-rows",
          ),
        ],
        true,
      ),
    );
    if (k.priceToHitCents !== null) {
      parts.push(
        card([
          h("h2", {}, "What it needed to charge"),
          bigNumber(
            "To pay your shop rate",
            formatCents(k.priceToHitCents),
            k.gapPerHourCents !== null
              ? `${k.gapPerHourCents >= 0 ? "You were ahead by" : "You were behind by"} ${formatCents(Math.abs(k.gapPerHourCents))} an hour.`
              : undefined,
            undefined,
            "co-needed",
          ),
        ]),
      );
    }
  } else if (view.checkMessage) {
    parts.push(notice("warning", "No pay an hour yet", view.checkMessage));
  }

  const stageRows: [string, string][] = c.stages.map((s) => [
    s.stage,
    `${minutesText(s.quotedMinutes)} quoted, ${minutesText(s.actualMinutes)} actual (${s.differenceMinutes >= 0 ? "+" : ""}${minutesText(s.differenceMinutes)}${s.ratio !== null ? `, x${Number(s.ratio.toFixed(2))}` : ""})`,
  ]);
  parts.push(
    card([
      h("h2", {}, "Quoted against actual"),
      rows(stageRows, "co-stages"),
      rows(
        [
          ["Total time", `${c.quotedHours} h quoted, ${c.actualHours} h actual`],
          [
            "Materials",
            `${formatCents(job.quotedMaterialsCents)} quoted, ${formatCents(view.materialsCents)} actual (${signed(c.materialsGapCents)})`,
          ],
          [
            "Other costs",
            `${formatCents(job.quotedExtrasCents)} quoted, ${formatCents(view.otherCents)} actual (${signed(c.extrasGapCents)})`,
          ],
          [
            "Profit an hour",
            c.profitPerHourCents === null
              ? "No time logged"
              : `${formatCents(c.profitPerHourCents)} (${c.quotedProfitPerHourCents === null ? "no quote" : `${formatCents(c.quotedProfitPerHourCents)} as quoted`})`,
          ],
        ],
        "co-totals",
      ),
      view.usedQuotedMaterials
        ? h("p", { class: "bb-help" }, "No materials were logged, so the quote's amount was used.")
        : null,
      view.usedQuotedOther
        ? h(
            "p",
            { class: "bb-help" },
            "No other costs were logged, so the quote's amount was used.",
          )
        : null,
    ]),
  );
  const math = workingBlock([...(view.check?.working ?? []), ...c.working], "co-math");
  parts.push(math.root);
  return stack(parts, "closeout");
}

export function finishView(ctx: Ctx, id: string): View {
  const store = ctx.store;
  const job = store.state.jobs[id];
  if (!job) {
    return stack([
      pageHeader("Job not found", undefined, { text: "Jobs", hash: "jobs" }),
      notice("warning", "That job is not here", "It may have been deleted."),
    ]);
  }
  if (job.status === "closed") {
    return stack([
      pageHeader("Finished already", undefined, { text: "Back to the job", hash: `job-${job.id}` }),
      notice("info", "This job is closed", "Open the job to see how it went."),
    ]);
  }
  const rate = store.rate();
  if (!rate) {
    return stack([
      pageHeader("Finish this job", undefined, { text: "Back to the job", hash: `job-${job.id}` }),
      notice(
        "warning",
        "Set your shop rate first",
        h("a", { href: "#shoprate" }, "Open the shop rate"),
      ),
    ]);
  }
  let price = dollarsText(job.quotedPriceCents);
  let fee = "0";
  const result = h("div", { class: "bb-stack", id: "fin-result", "aria-live": "polite" });
  const save = btn("Close this job", { block: true, id: "fin-save", disabled: true });
  const priceField = textField("fin-price", "Final price you charged", {
    value: price,
    inputmode: "decimal",
    prefix: "$",
    onInput: (v) => {
      price = v;
      update();
    },
  });
  const feeField = textField("fin-fee", "Card fee percent", {
    value: fee,
    inputmode: "decimal",
    suffix: "%",
    help: "Use 0 if you were paid in cash or by check.",
    onInput: (v) => {
      fee = v;
      update();
    },
  });
  let ready: { cents: number; fee: number } | null = null;
  // Only a job that ran over is asked why. One optional tap, nothing chosen.
  let overReason: OverReason | null = null;
  const overCard = jobRanOver(job)
    ? card([
        choiceRow<OverReason>(
          "fin-over",
          "Why did it run over?",
          OVER_OPTIONS,
          null,
          (v) => {
            overReason = v;
          },
          "Optional. You can skip this.",
        ),
      ])
    : null;

  function update() {
    priceField.setError(null);
    feeField.setError(null);
    clear(result);
    ready = null;
    save.disabled = true;
    let cents: number;
    let feePercent: number;
    try {
      cents = money(price, "price");
    } catch (e) {
      priceField.setError(plainError(e).message);
      return;
    }
    try {
      feePercent = num(fee, "fee", 0);
    } catch (e) {
      feeField.setError(plainError(e).message);
      return;
    }
    try {
      const view = computeJobCloseout(job!, cents, feePercent, {
        overheadPerHourCents: rate!.overheadPerHourCents,
        payPerHourCents: rate!.payPerHourCents,
      });
      result.appendChild(closeoutBlock(view, job!, cents, feePercent));
      if (view.check) {
        ready = { cents, fee: feePercent };
        save.disabled = false;
      }
    } catch (e) {
      const p = plainError(e);
      if (/fee/i.test(p.message) || p.field === "cardFeePercent") feeField.setError(p.message);
      else result.appendChild(notice("error", "That does not add up", p.message));
    }
  }
  save.addEventListener("click", () => {
    if (!ready) return;
    if (store.finishJob(job.id, ready.cents, ready.fee, overReason)) {
      ctx.go(`job-${job.id}`);
    } else {
      ctx.toast("The job could not be closed. Check the numbers.");
    }
  });
  const view = stack([
    pageHeader("Finish this job", job.name, { text: "Back to the job", hash: `job-${job.id}` }),
    card([
      h("h2", {}, "What happened"),
      h(
        "form",
        { class: "bb-stack", id: "fin-form", onSubmit: (e) => e.preventDefault() },
        priceField.root,
        feeField.root,
      ),
    ]),
    overCard,
    result,
    save,
  ]);
  update();
  return view;
}
