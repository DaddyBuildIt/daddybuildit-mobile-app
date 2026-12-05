import { z } from "zod";
import { api } from "@/server/api";
import { idOr404 } from "@/server/ids";
import { getJobDetail, jobNotFound } from "@/server/jobs/store";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/jobs/[id]
 *   -> { job: { id, quoteId, title, customerName, status, priceCents, depositCents,
 *               depositReceivedAt, depositNote, paymentLink, createdAt,
 *               stages: [{ key, quotedMinutes, loggedMinutes }],
 *               entries: [{ id, stage, minutes, startedAt, endedAt, note, createdAt,
 *                           replacedById, replacedAt, fixesAnother }],
 *               expenses: [{ id, kind, name, amountCents, spentOn, receiptFileId }],
 *               totals: { quotedMinutes, loggedMinutes, materialsCents, extrasCents } } }
 *
 * Everything the job screen shows. The stages are the stages of the quote's
 * kind of work, in the kind's order, then any stage quoted on the approved
 * version that the kind lacks. Quoted minutes come from the approved
 * version's labour lines; logged minutes leave out replaced entries. Entries
 * are newest first, replaced ones included and marked. Another shop's job is
 * a plain 404.
 */
export const GET = api.get({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "job");
    const job = await run((tx) => getJobDetail(tx, shop.id, id));
    if (!job) throw jobNotFound();
    return { job };
  },
});
