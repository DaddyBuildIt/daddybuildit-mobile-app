import { z } from "zod";
import { api, Reply } from "@/server/api";
import { idOr404, notFound } from "@/server/ids";
import { linkUrl, listLinks, makeLink, turnOffLinks } from "@/server/quotes/sending";

export const dynamic = "force-dynamic";

const Params = z.object({ id: z.string().max(64) });

async function exists(
  tx: { query: (sql: string, p: unknown[]) => Promise<{ rowCount: number }> },
  shopId: string,
  id: string,
) {
  const r = await tx.query("select 1 from app.quotes where id = $1 and org_id = $2", [id, shopId]);
  return r.rowCount > 0;
}

/**
 * GET /api/v1/quotes/[id]/links
 *   -> { links: [{ versionNo, createdAt, expiresAt, revokedAt, state }] }
 *
 * Newest first. `state` is live, expired or turned_off. Dates and states
 * only: never a token or a hash. Another shop's quote is a plain 404.
 */
export const GET = api.get({
  auth: "shop",
  params: Params,
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "quote");
    const links = await run(async (tx) =>
      (await exists(tx, shop.id, id)) ? listLinks(tx, shop.id, id) : null,
    );
    if (!links) throw notFound("quote");
    return { links };
  },
});

/**
 * POST /api/v1/quotes/[id]/links {}   (Idempotency-Key required)
 *   -> 201 { link: { url, expiresAt, shownNow: true }, links }
 *
 * A new link for the sent version (the quote must be sent or approved).
 * Other links keep working. `url` is shown this once; a repeat with the same
 * Idempotency-Key makes nothing and gets `url: null`, `shownNow: false`.
 * 409 `quote_not_sent` or `quote_closed`.
 */
export const POST = api.post({
  auth: "shop",
  params: Params,
  body: z.object({}).strict(),
  idempotency: "required",
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "quote");
    const out = await run(async (tx) => {
      const link = await makeLink(tx, shop.id, id);
      if (!link) return null;
      return { link, links: await listLinks(tx, shop.id, id) };
    });
    if (!out) throw notFound("quote");
    const { link, links } = out;
    return new Reply(
      201,
      { link: { url: linkUrl(link.token), expiresAt: link.expiresAt, shownNow: true }, links },
      [],
      { link: { url: null, expiresAt: link.expiresAt, shownNow: false }, links },
    );
  },
});

/**
 * DELETE /api/v1/quotes/[id]/links {}
 *   -> { turnedOff: n, links }
 *
 * Turns off every working link of the quote, for every version. A link that
 * is off shows the customer the same "not active" page as an unknown one.
 */
export const DELETE = api.delete({
  auth: "shop",
  params: Params,
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "quote");
    const out = await run(async (tx) => {
      const turnedOff = await turnOffLinks(tx, shop.id, id);
      if (turnedOff === null) return null;
      return { turnedOff, links: await listLinks(tx, shop.id, id) };
    });
    if (!out) throw notFound("quote");
    return out;
  },
});
