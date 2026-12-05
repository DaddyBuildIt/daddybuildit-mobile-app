// The shell: routes a plain #name to a screen, keeps the tabs, banner and save
// state, and gives every screen the same small set of helpers.
import type { Store } from "./store";
import type { Syncer, SaveState } from "./sync";
import { h, clear } from "./ui/dom";
import { btn, notice, stack, pageHeader } from "./ui/kit";
import { openConfirm } from "./ui/dialog";
import type { Ctx, View } from "./ui/ctx";
import { welcomeView } from "./views/welcome";
import { shopRateView } from "./views/shoprate";
import { customerView, quoteView, quotesView } from "./views/quotes";
import { finishView, jobView, jobsView } from "./views/jobs";
import { todayView } from "./views/today";
import { suggestionsView } from "./views/suggestions";
import { numbersView } from "./views/numbers";
import { exportView, listEditorView, moreView, restoreView } from "./views/more";

const SAVE_TEXT: Record<SaveState, string> = {
  local: "Saved on this phone only",
  saving: "Saving",
  saved: "Saved",
};

const TAB_OF: Record<string, string> = {
  today: "today",
  quotes: "quotes",
  quote: "quotes",
  customer: "quotes",
  jobs: "jobs",
  job: "jobs",
  finish: "jobs",
  suggestions: "jobs",
  numbers: "more",
  more: "more",
  shoprate: "more",
  kinds: "more",
  stages: "more",
  export: "more",
  restore: "more",
};

export function parseHash(hash: string): { name: string; arg: string } {
  const m = /^#?([a-z]+)(?:-([a-z][a-z0-9]*))?$/.exec(hash);
  if (!m) return { name: "today", arg: "" };
  return { name: m[1]!, arg: m[2] ?? "" };
}

export interface AppOptions {
  store: Store;
  syncer: Syncer;
  win?: Window;
  now?: () => Date;
}

export function startApp(opts: AppOptions) {
  const { store, syncer } = opts;
  const win = opts.win ?? window;
  const doc = win.document;
  const now = opts.now ?? (() => new Date());
  const main = doc.getElementById("main")!;
  const banner = doc.getElementById("banner")!;
  const overlay = doc.getElementById("overlay")!;
  const toastEl = doc.getElementById("toast")!;
  const saveEl = doc.getElementById("save-state")!;
  const tabsEl = doc.getElementById("tabs")!;
  let cleanups: (() => void)[] = [];
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let deferred = false;

  const ctx: Ctx = {
    store,
    syncer,
    now,
    go(hash) {
      if (win.location.hash === `#${hash}`) render(false);
      else win.location.hash = hash;
    },
    refresh(focusId) {
      render(false, focusId);
    },
    toast(message) {
      toastEl.textContent = message;
      toastEl.hidden = false;
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastEl.hidden = true;
      }, 4500);
    },
    confirm: (o) => openConfirm(overlay, o),
    every(fn, ms = 1000) {
      const t = setInterval(fn, ms);
      cleanups.push(() => clearInterval(t));
    },
  };

  function view(name: string, arg: string): View {
    switch (name) {
      case "welcome":
        return welcomeView(ctx);
      case "today":
        return todayView(ctx);
      case "shoprate":
        return shopRateView(ctx);
      case "quotes":
        return quotesView(ctx);
      case "quote":
        return quoteView(ctx, arg);
      case "customer":
        return customerView(ctx, arg);
      case "jobs":
        return jobsView(ctx);
      case "job":
        return jobView(ctx, arg);
      case "finish":
        return finishView(ctx, arg);
      case "suggestions":
        return suggestionsView(ctx);
      case "numbers":
        return numbersView(ctx);
      case "more":
        return moreView(ctx);
      case "kinds":
        return listEditorView(ctx, "kinds");
      case "stages":
        return listEditorView(ctx, "stages");
      case "export":
        return exportView(ctx);
      case "restore":
        return restoreView(ctx);
      default:
        return todayView(ctx);
    }
  }

  function updateChrome(name: string) {
    const welcome = name === "welcome";
    tabsEl.hidden = welcome;
    const active = TAB_OF[name] ?? "today";
    tabsEl.querySelectorAll<HTMLAnchorElement>("a[data-tab]").forEach((a) => {
      if (!welcome && a.dataset.tab === active) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    clear(banner);
    if (store.state.shop.mode === "sample" && !welcome) {
      banner.appendChild(
        h(
          "div",
          { class: "bb-banner", id: "sample-banner", role: "note" },
          h("span", {}, "Made-up example data"),
          btn("Clear it", {
            variant: "secondary",
            id: "sample-clear",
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
          }),
        ),
      );
    }
    saveEl.textContent = SAVE_TEXT[syncer.state];
  }

  function render(navigated: boolean, focusId?: string) {
    for (const c of cleanups) c();
    cleanups = [];
    let { name, arg } = parseHash(win.location.hash);
    // First open: nothing is set up yet, so show the welcome (or the restore page).
    if (!store.hasData && name !== "welcome" && name !== "restore") {
      name = "welcome";
      arg = "";
    } else if (store.hasData && name === "welcome") {
      name = "today";
    }
    const scroll = navigated ? 0 : win.scrollY;
    let el: View;
    try {
      el = view(name, arg);
    } catch {
      el = stack([
        pageHeader("Something went wrong"),
        notice(
          "error",
          "This screen could not be shown",
          "Your data is safe. Go back to Today and try again.",
        ),
        h("a", { class: "bb-btn", href: "#today" }, "Go to Today"),
      ]);
    }
    clear(main);
    main.appendChild(el);
    updateChrome(name);
    win.scrollTo(0, scroll);
    if (focusId) {
      const target = doc.getElementById(focusId);
      if (target) {
        target.focus({ preventScroll: false });
      }
    } else if (navigated) {
      doc.getElementById("page-title")?.focus({ preventScroll: true });
    }
  }

  win.addEventListener("hashchange", () => render(true));
  syncer.onState((s) => {
    saveEl.textContent = SAVE_TEXT[s];
  });
  store.subscribe((e) => {
    if (e.source === "local") return;
    const a = doc.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && main.contains(a)) {
      deferred = true;
      return;
    }
    render(false);
  });
  doc.addEventListener("focusout", () => {
    if (deferred) {
      deferred = false;
      setTimeout(() => {
        const a = doc.activeElement;
        if (!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) render(false);
      }, 0);
    }
  });
  render(false);
  return { ctx, render };
}
