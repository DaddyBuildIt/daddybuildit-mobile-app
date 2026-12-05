import { z } from "zod";
import { api, ApiError } from "@/server/api";
import { checkPaymentLink, checkValidDays, type QuoteSettings } from "@/lib/quote-settings";
import { recordEvent } from "@/server/events";
import type { Db } from "@benchbook/db";

export const dynamic = "force-dynamic";

async function read(tx: Db, shopId: string): Promise<QuoteSettings> {
  const r = await tx.query<{ payment_link: string | null; quote_valid_days: number }>(
    "select payment_link, quote_valid_days from app.organizations where id = $1",
    [shopId],
  );
  const row = r.rows[0]!;
  return { paymentLink: row.payment_link, quoteValidDays: row.quote_valid_days };
}

/** GET /api/v1/shop/quote-settings -> { settings: { paymentLink, quoteValidDays } } */
export const GET = api.get({
  auth: "shop",
  handler: async ({ shop, run }) => ({ settings: await run((tx) => read(tx, shop.id)) }),
});

const Body = z.object({
  paymentLink: z
    .string({ error: "Send the payment link as text, or leave it blank." })
    .max(2000)
    .nullable()
    .transform((v, ctx) => {
      const checked = checkPaymentLink(v ?? "");
      if (!checked.ok) {
        ctx.addIssue({ code: "custom", message: checked.message });
        return z.NEVER;
      }
      return checked.value;
    }),
  quoteValidDays: z
    .number({ error: "Use a whole number of days, like 30." })
    .transform((v, ctx) => {
      const checked = checkValidDays(String(v));
      if (!checked.ok) {
        ctx.addIssue({ code: "custom", message: checked.message });
        return z.NEVER;
      }
      return checked.value;
    }),
});

/**
 * PUT /api/v1/shop/quote-settings { paymentLink: string | null, quoteValidDays }
 *   -> { settings }
 *
 * Owners only (403 for a member). The payment link is the shop's own page for
 * taking the deposit: https only, no spaces, no user name or password, at most
 * 500 characters; blank or null removes it. A link works for 1 to 365 days.
 * Only quotes sent after this change use the new values.
 */
export const PUT = api.put({
  auth: "shop",
  body: Body,
  handler: async ({ body, shop, role, run }) => {
    if (role !== "owner") {
      throw new ApiError(403, "not_allowed", "Only the shop's owner can change these settings.");
    }
    const settings = await run(async (tx) => {
      await tx.query(
        "update app.organizations set payment_link = $2, quote_valid_days = $3 where id = $1",
        [shop.id, body.paymentLink, body.quoteValidDays],
      );
      await recordEvent(tx, shop.id, "quote_settings_saved", {
        has_payment_link: body.paymentLink !== null,
        valid_days: body.quoteValidDays,
      });
      return read(tx, shop.id);
    });
    return { settings };
  },
});
