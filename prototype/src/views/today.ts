import { formatCents } from "../calc";
import { h } from "../ui/dom";
import { bigNumber, btn, card, empty, linkBtn, notice, pageHeader, stack } from "../ui/kit";
import type { Ctx, View } from "../ui/ctx";
import { clockText, describeSeconds } from "../util";
import { quotePrice, quoteStatus } from "./common";
import { totalSeconds } from "../calc";

export function todayView(ctx: Ctx): View {
  const store = ctx.store;
  const rate = store.rate();
  const parts: (HTMLElement | null)[] = [
    pageHeader(
      "Today",
      ctx.now().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }),
    ),
  ];

  if (!rate) {
    parts.push(
      card([
        h("h2", {}, "First, your shop rate"),
        h("p", {}, "Every quote starts from what one hour in your shop has to earn."),
        linkBtn("Set my shop rate", "shoprate", { block: true, id: "today-rate" }),
      ]),
    );
  }

  const timer = store.state.misc.timer;
  if (timer) {
    const job = store.state.jobs[timer.jobId];
    const clockEl = h(
      "div",
      { class: "bb-big__value", id: "today-clock", role: "timer" },
      clockText((ctx.now().getTime() - new Date(timer.startedAt).getTime()) / 1000),
    );
    ctx.every(() => {
      clockEl.textContent = clockText(
        (ctx.now().getTime() - new Date(timer.startedAt).getTime()) / 1000,
      );
    });
    parts.push(
      card(
        [
          h(
            "div",
            { class: "bb-big" },
            h("div", { class: "bb-big__label" }, `Timer running: ${timer.stage}`),
            clockEl,
            h("div", { class: "bb-big__note" }, job ? job.name : "A job"),
          ),
          btn("Stop the timer", {
            block: true,
            id: "today-stop",
            onClick: () => {
              store.stopTimer();
              ctx.toast("Time added.");
              ctx.refresh("today-stop");
            },
          }),
          job
            ? linkBtn("Open the job", `job-${job.id}`, {
                variant: "secondary",
                block: true,
                id: "today-open-job",
              })
            : null,
        ],
        true,
      ),
    );
  }

  const openJobs = Object.values(store.state.jobs)
    .filter((j) => j.status === "open")
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  if (openJobs.length > 0) {
    const ul = h("ul", { class: "bb-list", id: "today-jobs" });
    for (const j of openJobs) {
      ul.appendChild(
        h(
          "li",
          {},
          h(
            "a",
            { class: "bb-listlink", href: `#job-${j.id}` },
            h("span", { class: "bb-listlink__title" }, j.name),
            h("span", { class: "bb-listlink__meta" }, `${describeSeconds(totalSeconds(j))} logged`),
            h("span", { class: "bb-listlink__num" }, formatCents(j.quotedPriceCents)),
          ),
        ),
      );
    }
    parts.push(stack([h("h2", {}, "Jobs in progress"), ul]));
  }

  const waiting = Object.values(store.state.quotes)
    .filter((q) => !q.approvedAt && !q.jobId)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  if (waiting.length > 0) {
    const ul = h("ul", { class: "bb-list", id: "today-quotes" });
    for (const q of waiting) {
      ul.appendChild(
        h(
          "li",
          {},
          h(
            "a",
            { class: "bb-listlink", href: `#quote-${q.id}` },
            h("span", { class: "bb-listlink__title" }, q.jobName.trim() || "Untitled job"),
            h("span", { class: "bb-listlink__meta" }, quoteStatus(q)),
            quotePrice(q) ? h("span", { class: "bb-listlink__num" }, quotePrice(q)) : null,
          ),
        ),
      );
    }
    parts.push(stack([h("h2", {}, "Quotes waiting"), ul]));
  }

  if (openJobs.length === 0 && waiting.length === 0 && !timer) {
    parts.push(empty("Nothing waiting", "Start a quote. The price shows up as you type."));
  }
  if (rate) {
    parts.push(
      card([
        bigNumber(
          "Your shop rate",
          `${formatCents(rate.rateCents)}`,
          "an hour",
          undefined,
          "today-rate-value",
        ),
      ]),
      btn("New quote", {
        block: true,
        id: "today-new-quote",
        onClick: () => {
          const q = store.createQuote();
          ctx.go(`quote-${q.id}`);
        },
      }),
    );
  }
  parts.push(
    linkBtn("Your numbers", "numbers", { variant: "secondary", block: true, id: "today-numbers" }),
  );
  if (store.state.shop.mode === "none") parts.push(notice("info", null, "Nothing here yet."));
  return stack(parts);
}
