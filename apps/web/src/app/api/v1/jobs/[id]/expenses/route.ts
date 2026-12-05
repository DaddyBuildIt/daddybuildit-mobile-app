import { z } from "zod";
import { api, created } from "@/server/api";
import { idOr404 } from "@/server/ids";
import { addExpense } from "@/server/jobs/expenses";
import {
  ExpenseAmount,
  ExpenseDay,
  ExpenseKindField,
  ExpenseName,
  ReceiptId,
} from "@/server/jobs/schemas";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/jobs/[id]/expenses   (Idempotency-Key required)
 *   { kind: "material" | "extra", name, amountCents, spentOn: "YYYY-MM-DD", receiptFileId? }
 *   -> 201 { expense: { id, kind, name, amountCents, spentOn, receiptFileId } }
 *
 * Money really spent on the job, in whole cents, more than zero. The receipt
 * is a photo already added with POST /api/v1/jobs/[id]/receipts. 409 on a
 * closed or cancelled job; another shop's job is a plain 404.
 */
export const POST = api.post({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  body: z.object({
    kind: ExpenseKindField,
    name: ExpenseName,
    amountCents: ExpenseAmount,
    spentOn: ExpenseDay,
    receiptFileId: ReceiptId.optional(),
  }),
  idempotency: "required",
  handler: async ({ params, body, shop, run }) => {
    const jobId = idOr404(params.id, "job");
    return created({ expense: await run((tx) => addExpense(tx, shop.id, jobId, body)) });
  },
});
