import { h } from "../ui/dom";
import { btn, linkBtn, notice, stack } from "../ui/kit";
import type { Ctx, View } from "../ui/ctx";

export function welcomeView(ctx: Ctx): View {
  let busy = false;
  const look = btn("Look around with a made-up shop", {
    variant: "secondary",
    block: true,
    id: "welcome-sample",
    onClick: async () => {
      if (busy) return;
      busy = true;
      look.disabled = true;
      try {
        await ctx.store.loadSample();
        ctx.go("today");
      } catch {
        ctx.toast("The made-up shop could not load. Try again.");
        busy = false;
        look.disabled = false;
      }
    },
  });
  return stack([
    h(
      "header",
      { class: "bb-header" },
      h("p", { class: "bb-eyebrow" }, "Benchbook"),
      h("h1", { id: "page-title", tabindex: "-1" }, "Know what a job has to cost."),
    ),
    h(
      "p",
      { class: "bb-lede" },
      "Benchbook works out your shop rate, prices a job before you say yes, and shows what the job really paid when it is done. Then it helps you fix your next quote.",
    ),
    stack([
      btn("Set up my shop", {
        block: true,
        id: "welcome-setup",
        onClick: () => {
          ctx.store.beginShop();
          ctx.go("shoprate");
        },
      }),
      look,
      linkBtn("Restore from an export", "restore", {
        variant: "quiet",
        block: true,
        id: "welcome-restore",
      }),
    ]),
    notice(
      "info",
      "Try it in your own shop",
      "This phone version is for trying the flow in your own shop. Do not type customer names, phone numbers or emails here yet.",
    ),
  ]);
}
