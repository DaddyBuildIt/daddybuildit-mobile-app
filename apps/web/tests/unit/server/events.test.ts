// @vitest-environment node
import { createPgliteDb, migrate, type DbConnection } from "@benchbook/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EVENT_NAMES, recordEvent, type EventProps } from "@/server/events";

let db: DbConnection;
let shopId: string;

beforeAll(async () => {
  db = await createPgliteDb();
  await migrate(db);
  const r = await db.query<{ id: string }>(
    "insert into app.organizations (name) values ('Event Demo Shop') returning id",
  );
  shopId = r.rows[0]!.id;
});
afterAll(async () => {
  await db.close();
});

const stored = async () =>
  (
    await db.query<{ name: string; props: unknown }>(
      "select name, props from app.events where org_id = $1",
      [shopId],
    )
  ).rows;

describe("recordEvent", () => {
  it("has the names this slice records", () => {
    expect(EVENT_NAMES).toEqual([
      "shop_rate_saved",
      "job_type_created",
      "job_type_archived",
      "customer_created",
      "quote_created",
      "quote_deleted",
      "export_made",
      "quote_sent",
      "quote_link_made",
      "quote_links_turned_off",
      "quote_version_started",
      "quote_closed_by_hand",
      "quote_settings_saved",
      "job_started",
      "time_logged",
      "time_corrected",
      "expense_added",
      "expense_changed",
      "expense_removed",
      "receipt_added",
      "deposit_marked",
      "job_status_changed",
      "job_closed",
      "suggestion_decided",
      "multiplier_removed",
      "change_order_started",
      "change_order_dropped",
      "change_order_approved",
    ]);
  });

  it("writes the event with its plain values", async () => {
    await db.tx((tx) =>
      recordEvent(tx, shopId, "shop_rate_saved", {
        version: 2,
        flag: true,
        none: null,
        code: "1.0.1",
      }),
    );
    expect(await stored()).toEqual([
      { name: "shop_rate_saved", props: { version: 2, flag: true, none: null, code: "1.0.1" } },
    ]);
  });

  it("refuses values that could hold a name, an email or free text", async () => {
    const attempts: EventProps[] = [
      { who: "Maple Street" },
      { email: "a@example.com" },
      { note: "x".repeat(65) },
      { Bad: 1 },
      { n: Number.NaN },
      Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, i])),
    ];
    for (const props of attempts) {
      await expect(
        db.tx((tx) => recordEvent(tx, shopId, "customer_created", props)),
      ).rejects.toThrow();
    }
    expect(await stored()).toHaveLength(1);
  });

  it("joins the caller's transaction, so a rollback removes it", async () => {
    await expect(
      db.tx(async (tx) => {
        await recordEvent(tx, shopId, "job_type_created", { stage_count: 3 });
        throw new Error("undo");
      }),
    ).rejects.toThrow("undo");
    expect(await stored()).toHaveLength(1);
  });
});
