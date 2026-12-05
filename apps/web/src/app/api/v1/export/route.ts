import { z } from "zod";
import { api, ApiError, FileReply } from "@/server/api";
import { recordEvent } from "@/server/events";
import { buildExport } from "@/server/export";
import { MAX_EXPORT_ROWS } from "@/server/export-tables";

export const dynamic = "force-dynamic";

/** YYYY-MM-DD on the shop's own clock. */
function dayInZone(now: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/**
 * POST /api/v1/export {}
 *
 * Any member may export. Answers with one JSON file to save
 * (`benchbook-export-YYYY-MM-DD.json`) holding every row the shop owns, table
 * by table, read as the signed-in person so row security limits it to their
 * shop. It is recorded in `exports` and as an `export_made` event (counts
 * only). A shop too large for one file gets a plain 413 message.
 *
 * No Idempotency-Key: asking twice just makes a second harmless record, and a
 * stored copy of the whole file is exactly what we must not keep.
 */
export const POST = api.post({
  auth: "shop",
  body: z.object({}),
  handler: async ({ shop, run }) => {
    const now = new Date();
    const outcome = await run(async (tx) => {
      const built = await buildExport(tx, {
        shopId: shop.id,
        shopName: shop.name,
        timeZone: shop.timeZone,
        now,
      });
      await tx.query(
        `insert into app.exports (org_id, format, status, requested_at, completed_at)
         values ($1, 'json', $2, $3, $3)`,
        [shop.id, built.tooLarge ? "failed" : "ready", now],
      );
      if (!built.tooLarge) {
        await recordEvent(tx, shop.id, "export_made", {
          tables: built.tableCount,
          rows: built.rowCount,
          bytes: built.text.length,
        });
      }
      return built;
    });
    if (outcome.tooLarge) {
      throw new ApiError(
        413,
        "export_too_large",
        `Your shop holds more than we can put in one file (over ${MAX_EXPORT_ROWS.toLocaleString("en-US")} rows). Please get in touch and we will send it another way.`,
      );
    }
    const day = dayInZone(now, shop.timeZone);
    return new FileReply(
      `benchbook-export-${day}.json`,
      "application/json; charset=utf-8",
      outcome.text,
    );
  },
});
