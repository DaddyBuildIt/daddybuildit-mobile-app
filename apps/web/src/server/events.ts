import "server-only";
import type { Db } from "@benchbook/db";

/**
 * Usage events: a name, the shop, a time and a few plain values, so we can
 * count how the product is used. Never personal data.
 *
 * Add a new event by adding its name to EVENT_NAMES, then call
 * `recordEvent(tx, shop.id, "your_event", { ... })` inside the same
 * transaction as the change it describes (the `tx` that `run` gives you).
 */
export const EVENT_NAMES = [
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
] as const;

export type EventName = (typeof EVENT_NAMES)[number];

/** A flat object of plain values. See `packages/db/README.md`, table `events`. */
export type EventProps = Record<string, number | boolean | null | string>;

const KEY = /^[a-z][a-z0-9_]{0,39}$/;
// The database refuses anything else (no spaces, no "@"): a name, an email or a note cannot fit.
const TEXT = /^[A-Za-z0-9_.:-]{0,64}$/;
const MAX_PROPS = 16;

/**
 * Writes one event inside the caller's transaction. Props must be a few plain
 * values: numbers, true or false, or short codes such as "1.0.1". Never a
 * name, an email, a note or any text a person typed. The same rules are
 * checked here first, so a mistake fails in a test instead of in production.
 */
export async function recordEvent(
  tx: Db,
  shopId: string,
  name: EventName,
  props: EventProps = {},
): Promise<void> {
  const keys = Object.keys(props);
  if (keys.length > MAX_PROPS) throw new Error(`An event holds at most ${MAX_PROPS} values.`);
  for (const key of keys) {
    const value = props[key];
    const fine =
      KEY.test(key) &&
      (value === null ||
        typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value)) ||
        (typeof value === "string" && TEXT.test(value)));
    if (!fine) throw new Error(`The event value "${key}" is not a plain value.`);
  }
  await tx.query("insert into app.events (org_id, name, props) values ($1, $2, $3::jsonb)", [
    shopId,
    name,
    JSON.stringify(props),
  ]);
}
