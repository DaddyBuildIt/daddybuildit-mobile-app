import { z } from "zod";
import { api, Reply } from "@/server/api";
import { idOr404, notFound } from "@/server/ids";
import { getQuoteDetail } from "@/server/quotes/store";
import { linkUrl, quoteHasJob, sendQuote } from "@/server/quotes/sending";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/quotes/[id]/send { fingerprint }   (Idempotency-Key required)
 *   -> 201 { quote, link: { url, expiresAt, shownNow: true } }
 *
 * Sends the newest version, which must be a draft of a draft quote. In one
 * transaction: checks the stored fingerprint against the stored contents and
 * against `fingerprint` (the one the maker previewed), freezes the version,
 * sets the quote to sent, writes the customer's copy, and makes a private
 * link that works for the shop's `quote_valid_days`. `url` is built from
 * APP_URL and is shown this once: only the hash of its token is stored.
 *
 * A repeat with the same Idempotency-Key sends nothing again and gets
 * { quote, link: { url: null, expiresAt, shownNow: false } }: the token was
 * never stored, so it cannot be shown again. The maker makes a new link.
 *
 * 409: `already_sent`, `not_sendable`, `fingerprint_mismatch` (stored contents
 * do not match their fingerprint), `quote_changed` (not what was previewed),
 * `nothing_to_send` ($0.00). Another shop's quote is a plain 404.
 *
 * At the free plan's limit a new quote is refused (402 `plan_limit_reached`),
 * but a change to a job that is already running still sends.
 */
export const POST = api.post({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  body: z.object({
    fingerprint: z
      .string({ error: "Look at the preview again, then send." })
      .regex(/^[0-9a-f]{64}$/, { error: "Look at the preview again, then send." }),
  }),
  idempotency: "required",
  plan: "send_quote",
  // A change to a job that is already running is not new work: never held back.
  planExempt: (tx, shopId, params) => quoteHasJob(tx, shopId, params.id),
  handler: async ({ params, body, shop, run }) => {
    const id = idOr404(params.id, "quote");
    const out = await run(async (tx) => {
      const sent = await sendQuote(tx, shop.id, id, body.fingerprint);
      if (!sent) return null;
      return { sent, quote: (await getQuoteDetail(tx, shop.id, id))! };
    });
    if (!out) throw notFound("quote");
    const { sent, quote } = out;
    return new Reply(
      201,
      { quote, link: { url: linkUrl(sent.token), expiresAt: sent.expiresAt, shownNow: true } },
      [],
      { quote, link: { url: null, expiresAt: sent.expiresAt, shownNow: false } },
    );
  },
});
