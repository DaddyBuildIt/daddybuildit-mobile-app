import { z } from "zod";
import { api } from "@/server/api";
import { idOr404 } from "@/server/ids";
import { changeExpense, removeBytes, removeExpense } from "@/server/jobs/expenses";
import {
  ExpenseAmount,
  ExpenseDay,
  ExpenseKindField,
  ExpenseName,
  ReceiptId,
} from "@/server/jobs/schemas";

export const dynamic = "force-dynamic";

const Params = z.object({ id: z.string().max(64), expenseId: z.string().max(64) });

/**
 * PATCH /api/v1/jobs/[id]/expenses/[expenseId]
 *   { kind?, name?, amountCents?, spentOn?, receiptFileId?: string | null }
 *   -> { expense }
 *
 * Changes only what is sent (at least one thing). `receiptFileId: null` takes
 * the receipt photo off, and the photo is deleted when no expense uses it.
 * 409 on a closed or cancelled job; an expense of another job or shop is a
 * plain 404.
 */
export const PATCH = api.patch({
  auth: "shop",
  params: Params,
  body: z
    .object({
      kind: ExpenseKindField.optional(),
      name: ExpenseName.optional(),
      amountCents: ExpenseAmount.optional(),
      spentOn: ExpenseDay.optional(),
      receiptFileId: ReceiptId.nullable().optional(),
    })
    .refine((b) => Object.values(b).some((v) => v !== undefined), {
      error: "Send at least one thing to change.",
    }),
  handler: async ({ params, body, shop, run }) => {
    const jobId = idOr404(params.id, "job");
    const expenseId = idOr404(params.expenseId, "expense");
    const done = await run((tx) => changeExpense(tx, shop.id, jobId, expenseId, body));
    await removeBytes(done.droppedFile);
    return { expense: done.expense };
  },
});

/**
 * DELETE /api/v1/jobs/[id]/expenses/[expenseId] -> { deleted: true }
 *
 * Removes the expense, and its receipt photo when no other expense uses it.
 * 409 on a closed or cancelled job.
 */
export const DELETE = api.delete({
  auth: "shop",
  params: Params,
  handler: async ({ params, shop, run }) => {
    const jobId = idOr404(params.id, "job");
    const expenseId = idOr404(params.expenseId, "expense");
    const done = await run((tx) => removeExpense(tx, shop.id, jobId, expenseId));
    await removeBytes(done.droppedFile);
    return { deleted: true };
  },
});
