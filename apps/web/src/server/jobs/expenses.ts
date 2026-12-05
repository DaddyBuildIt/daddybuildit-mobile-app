import "server-only";
import { randomUUID } from "node:crypto";
import type { Db } from "@benchbook/db";
import type { ExpenseKind, ExpenseView } from "@/lib/jobs";
import { ApiError } from "@/server/api";
import { recordEvent } from "@/server/events";
import { getFileStore } from "@/server/storage/file-store";
import { sniffImage } from "@/server/storage/images";
import { receiptPath } from "@/server/storage/local-disk";
import {
  MAX_RECEIPT_PHOTOS_PER_JOB,
  receiptLimitMessage,
  receiptPhotosCounted,
  sweepUnusedReceipts,
} from "@/server/storage/receipt-limits";
import { jobNotFound, lockJob, requireWorkable } from "./store";

/**
 * Expenses (materials and extras) and their receipt photos. A receipt is a
 * `files` row (kind receipt) plus the bytes in the file store. The two are
 * always made and removed together: no row without bytes, no bytes without a row.
 */

interface ExpenseRow {
  id: string;
  kind: ExpenseKind;
  name: string;
  amount_cents: number;
  spent_on: string;
  receipt_file_id: string | null;
}

const COLUMNS = "id, kind, name, amount_cents, spent_on::text as spent_on, receipt_file_id";

const view = (r: ExpenseRow): ExpenseView => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  amountCents: r.amount_cents,
  spentOn: r.spent_on,
  receiptFileId: r.receipt_file_id,
});

/** A receipt of this shop, or a plain 400 (the photo may have been removed since). */
async function requireReceipt(tx: Db, shopId: string, fileId: string): Promise<void> {
  const r = await tx.query(
    "select 1 from app.files where id = $1 and org_id = $2 and kind = 'receipt'",
    [fileId, shopId],
  );
  if (r.rowCount === 0) {
    throw new ApiError(400, "invalid", "We could not find that receipt photo. Add it again.", {
      receiptFileId: "We could not find that receipt photo. Add it again.",
    });
  }
}

export interface NewExpense {
  kind: ExpenseKind;
  name: string;
  amountCents: number;
  spentOn: string;
  receiptFileId?: string;
}

export async function addExpense(
  tx: Db,
  shopId: string,
  jobId: string,
  input: NewExpense,
): Promise<ExpenseView> {
  const job = await lockJob(tx, shopId, jobId);
  if (!job) throw jobNotFound();
  requireWorkable(job, "expenses");
  if (input.receiptFileId) await requireReceipt(tx, shopId, input.receiptFileId);
  const r = await tx.query<ExpenseRow>(
    `insert into app.expenses (org_id, job_id, kind, name, amount_cents, spent_on, receipt_file_id)
     values ($1, $2, $3, $4, $5, $6::date, $7)
     returning ${COLUMNS}`,
    [
      shopId,
      jobId,
      input.kind,
      input.name,
      input.amountCents,
      input.spentOn,
      input.receiptFileId ?? null,
    ],
  );
  await recordEvent(tx, shopId, "expense_added", {
    kind: input.kind,
    has_receipt: input.receiptFileId !== undefined,
  });
  return view(r.rows[0]!);
}

export interface ExpensePatch {
  kind?: ExpenseKind;
  name?: string;
  amountCents?: number;
  spentOn?: string;
  /** A file id to attach, or null to take the receipt off. */
  receiptFileId?: string | null;
}

/**
 * Changes an expense. `droppedFile` is a receipt that no expense uses any
 * more (its row is already gone); the caller removes its bytes after the
 * transaction commits.
 */
export async function changeExpense(
  tx: Db,
  shopId: string,
  jobId: string,
  expenseId: string,
  patch: ExpensePatch,
): Promise<{ expense: ExpenseView; droppedFile: string | null }> {
  const job = await lockJob(tx, shopId, jobId);
  if (!job) throw jobNotFound();
  requireWorkable(job, "changes to expenses");
  const current = await tx.query<ExpenseRow>(
    `select ${COLUMNS} from app.expenses where id = $1 and org_id = $2 and job_id = $3 for update`,
    [expenseId, shopId, jobId],
  );
  const before = current.rows[0];
  if (!before) throw notFoundExpense();
  if (patch.receiptFileId) await requireReceipt(tx, shopId, patch.receiptFileId);
  const next = {
    kind: patch.kind ?? before.kind,
    name: patch.name ?? before.name,
    amount: patch.amountCents ?? before.amount_cents,
    spentOn: patch.spentOn ?? before.spent_on,
    receipt: patch.receiptFileId === undefined ? before.receipt_file_id : patch.receiptFileId,
  };
  const r = await tx.query<ExpenseRow>(
    `update app.expenses
        set kind = $4, name = $5, amount_cents = $6, spent_on = $7::date, receipt_file_id = $8
      where id = $1 and org_id = $2 and job_id = $3
      returning ${COLUMNS}`,
    [expenseId, shopId, jobId, next.kind, next.name, next.amount, next.spentOn, next.receipt],
  );
  const droppedFile =
    before.receipt_file_id !== null && before.receipt_file_id !== next.receipt
      ? await dropIfUnused(tx, shopId, before.receipt_file_id)
      : null;
  await recordEvent(tx, shopId, "expense_changed", {
    kind: next.kind,
    has_receipt: next.receipt !== null,
  });
  return { expense: view(r.rows[0]!), droppedFile };
}

export async function removeExpense(
  tx: Db,
  shopId: string,
  jobId: string,
  expenseId: string,
): Promise<{ droppedFile: string | null }> {
  const job = await lockJob(tx, shopId, jobId);
  if (!job) throw jobNotFound();
  requireWorkable(job, "changes to expenses");
  const gone = await tx.query<{ kind: ExpenseKind; receipt_file_id: string | null }>(
    `delete from app.expenses where id = $1 and org_id = $2 and job_id = $3
     returning kind, receipt_file_id`,
    [expenseId, shopId, jobId],
  );
  const row = gone.rows[0];
  if (!row) throw notFoundExpense();
  const droppedFile = row.receipt_file_id
    ? await dropIfUnused(tx, shopId, row.receipt_file_id)
    : null;
  await recordEvent(tx, shopId, "expense_removed", { kind: row.kind });
  return { droppedFile };
}

const notFoundExpense = () => new ApiError(404, "not_found", "We could not find that expense.");

/** Deletes a receipt row that no expense points at. Returns its path to remove the bytes, or null. */
async function dropIfUnused(tx: Db, shopId: string, fileId: string): Promise<string | null> {
  const used = await tx.query(
    "select 1 from app.expenses where org_id = $1 and receipt_file_id = $2 limit 1",
    [shopId, fileId],
  );
  if (used.rowCount > 0) return null;
  const gone = await tx.query<{ storage_path: string }>(
    "delete from app.files where id = $1 and org_id = $2 and kind = 'receipt' returning storage_path",
    [fileId, shopId],
  );
  return gone.rows[0]?.storage_path ?? null;
}

/** Removes the bytes of a dropped receipt, once the change that dropped it has committed. */
export async function removeBytes(path: string | null): Promise<void> {
  if (!path) return;
  try {
    await getFileStore().delete(path);
  } catch {
    // The row is gone; a stray file with no row is harmless and unreachable.
  }
}

// ---------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------

export class NotAnImage extends ApiError {
  constructor() {
    super(415, "not_an_image", "That is not a photo we can keep. Use a JPEG, PNG or WebP picture.");
  }
}

/**
 * Saves a receipt photo for a job: checks the job, looks at the bytes (never
 * the type or name the phone sent), writes the `files` row and the bytes. If
 * either half fails, neither is left behind. Returns the new file's id.
 */
export async function addReceipt(
  run: <T>(fn: (tx: Db) => Promise<T>) => Promise<T>,
  shopId: string,
  jobId: string,
  bytes: Uint8Array,
): Promise<string> {
  const fileId = randomUUID();
  const written: { path: string | null } = { path: null };
  let swept: string[] = [];
  let full = false;
  try {
    await run(async (tx) => {
      const job = await lockJob(tx, shopId, jobId);
      if (!job) throw jobNotFound();
      requireWorkable(job, "receipts");
      if (bytes.byteLength === 0) {
        throw new ApiError(400, "invalid", "Choose a photo to add.");
      }
      const image = sniffImage(bytes);
      if (!image) throw new NotAnImage();
      // Photos nobody attached to an expense, a day old, go first. When the job is full the
      // answer is sent after this transaction commits, so the clean-up is kept.
      swept = await sweepUnusedReceipts(tx, shopId);
      if ((await receiptPhotosCounted(tx, shopId, jobId)) >= MAX_RECEIPT_PHOTOS_PER_JOB) {
        full = true;
        return;
      }
      const where = receiptPath(shopId, fileId, image.ext);
      await tx.query(
        `insert into app.files (id, org_id, kind, storage_path, content_type, size_bytes, job_id)
         values ($1, $2, 'receipt', $3, $4, $5, $6)`,
        [fileId, shopId, where, image.contentType, bytes.byteLength, jobId],
      );
      written.path = where;
      await getFileStore().put(where, bytes, image.contentType);
      await recordEvent(tx, shopId, "receipt_added", { bytes: bytes.byteLength, type: image.ext });
    });
  } catch (error) {
    // The row rolled back with the transaction; take away any bytes that were written.
    await removeBytes(written.path);
    throw error;
  }
  // Committed: the swept rows are gone for good, so their bytes can go too.
  for (const path of swept) await removeBytes(path);
  if (full) {
    throw new ApiError(409, "receipt_limit", receiptLimitMessage(MAX_RECEIPT_PHOTOS_PER_JOB));
  }
  return fileId;
}
