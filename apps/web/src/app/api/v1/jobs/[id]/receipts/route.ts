import { z } from "zod";
import { api, created } from "@/server/api";
import { idOr404 } from "@/server/ids";
import { addReceipt } from "@/server/jobs/expenses";
import { MAX_RECEIPT_BYTES } from "@/server/storage/images";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/jobs/[id]/receipts   (the body is the photo's own bytes, not JSON)
 *   -> 201 { fileId }
 *
 * Adds a receipt photo. The wrapper's `raw` option lifts the JSON-only rule for
 * this route and nothing else: signed in, the same-site check, the rate limits
 * and the error shape all still apply. Whatever Content-Type or name the phone
 * sent is ignored; the first bytes decide, and only JPEG, PNG and WebP are
 * kept (415 `not_an_image` otherwise). At most 8 MB (413). The `files` row and
 * the bytes are made together: if either half fails, neither is left. The id
 * goes in `receiptFileId` when the expense is saved.
 *
 * No Idempotency-Key: a retry after a lost answer adds a second, unused photo,
 * which is harmless: photos no expense uses are removed once they are a day
 * old, when a photo is next added (`storage/receipt-limits.ts`). A job holds at
 * most MAX_RECEIPT_PHOTOS_PER_JOB photos (409 `receipt_limit`, in plain words).
 * 409 on a closed or cancelled job; another shop's job is a plain 404.
 */
export const POST = api.post({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  raw: { maxBytes: MAX_RECEIPT_BYTES },
  handler: async ({ params, bytes, shop, run }) => {
    const jobId = idOr404(params.id, "job");
    return created({ fileId: await addReceipt(run, shop.id, jobId, bytes ?? new Uint8Array()) });
  },
});
