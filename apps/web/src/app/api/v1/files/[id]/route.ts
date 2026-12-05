import { z } from "zod";
import { api, BytesReply } from "@/server/api";
import { RECEIPT_FILE_NAME } from "@/lib/jobs";
import { idOr404, notFound } from "@/server/ids";
import { getFileStore } from "@/server/storage/file-store";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/files/[id]
 *   -> the photo's bytes, shown in the page: the stored content type,
 *      `X-Content-Type-Options: nosniff`, `Content-Disposition: inline` under a
 *      fixed file name (receipt.jpg, receipt.png or receipt.webp, never the
 *      name anyone sent), `Cache-Control: private, no-store`.
 *
 * Only a receipt or photo of the signed-in person's shop, and only if it is a
 * JPEG, PNG or WebP. A file of another shop, a file that is not there and an
 * id that is not an id are all the same plain 404. Photos are never served
 * from a public folder.
 */
export const GET = api.get({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  handler: async ({ params, shop, run }) => {
    const id = idOr404(params.id, "file");
    const row = await run(async (tx) => {
      const r = await tx.query<{ storage_path: string; content_type: string }>(
        `select storage_path, content_type from app.files
          where id = $1 and org_id = $2 and kind in ('receipt', 'photo')`,
        [id, shop.id],
      );
      return r.rows[0];
    });
    const filename = row ? RECEIPT_FILE_NAME[row.content_type] : undefined;
    if (!row || !filename) throw notFound("file");
    const stored = await getFileStore().get(row.storage_path);
    if (!stored) throw notFound("file");
    return new BytesReply(filename, row.content_type, stored.bytes);
  },
});
