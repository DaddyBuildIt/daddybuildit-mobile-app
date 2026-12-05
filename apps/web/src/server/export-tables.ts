/**
 * The one list that decides what "Export everything" holds. A test
 * (tests/unit/server/export.test.ts) reads the database's own catalogue and
 * fails when a table exists that is in neither list below, so a new table
 * cannot be forgotten: add it to INCLUDED, or to LEFT_OUT with the reason.
 */

export interface IncludedTable {
  /** The table in the `app` schema. */
  table: string;
  /** Plain words for the owner, used in the file's own notes. */
  about: string;
  /** Columns left out of this table, with the reason (every other column is exported). */
  omit?: Record<string, string>;
}

export const INCLUDED: readonly IncludedTable[] = [
  { table: "organizations", about: "Your shop: its name, time zone and defaults." },
  {
    table: "memberships",
    about:
      "Who belongs to your shop and their role. Names and email addresses are added from their sign-in records; nothing else about their sign-in.",
  },
  { table: "rate_settings", about: "Every version of your shop rate, with how it was worked out." },
  { table: "job_types", about: "Your kinds of job, with their stages." },
  { table: "customers", about: "Your customers." },
  { table: "quotes", about: "Your quotes." },
  {
    table: "quote_versions",
    about: "Every version of every quote, with the full working. Money is in cents.",
  },
  { table: "quote_lines", about: "The lines of each quote version. Money is in cents." },
  { table: "public_quotes", about: "The cleaned copy of each quote your customer sees." },
  {
    table: "share_links",
    about:
      "The private links you made for customers: when each ends and whether you turned it off.",
    omit: { token_hash: "The secret behind the link. It would let someone open the link." },
  },
  { table: "approvals", about: "Each time a customer approved a quote, with the name they typed." },
  { table: "jobs", about: "Your jobs." },
  { table: "time_entries", about: "Time logged on jobs, in minutes." },
  { table: "expenses", about: "Costs on jobs. Money is in cents." },
  { table: "change_orders", about: "Changes to a job after it was approved." },
  { table: "closeouts", about: "What each finished job really paid. Money is in cents." },
  { table: "suggestions", about: "Suggested changes to your quotes, and what you decided." },
  { table: "suggestion_jobs", about: "Which finished jobs each suggestion was worked out from." },
  {
    table: "files",
    about:
      "A list of the files you added (receipts, photos). The files themselves are not in this export.",
    omit: { storage_path: "Where we keep the file inside our system. No use outside it." },
  },
  { table: "exports", about: "The times you exported your data." },
  { table: "privacy_requests", about: "Privacy requests recorded for your shop." },
  {
    table: "subscriptions",
    about: "Your plan with Benchbook.",
    omit: {
      provider_customer_id: "The payment company's own reference. No use to you.",
      provider_subscription_id: "The payment company's own reference. No use to you.",
    },
  },
  { table: "audit_log", about: "The activity log: who changed what, and when." },
];

export interface LeftOutTable {
  table: string;
  /** Why it is not exported. Shown in the file, in plain words. */
  reason: string;
}

export const LEFT_OUT: readonly LeftOutTable[] = [
  {
    table: "events",
    reason:
      "Plain counts of how the app is used (no names or content). They help us improve Benchbook and tell you nothing about your work.",
  },
  {
    table: "idempotency_keys",
    reason:
      "Plumbing that stops a tap from being counted twice. It holds copies of past answers and is no use to you.",
  },
  {
    table: "users",
    reason:
      "Sign-in records. Your team's names and email addresses are in memberships; nothing else about anyone's sign-in is exported.",
  },
  { table: "login_codes", reason: "Sign-in codes. A secret that could be misused." },
  { table: "sessions", reason: "Signed-in browsers. A secret that could be misused." },
  {
    table: "email_outbox",
    reason:
      "Copies of the emails Benchbook wrote to people, such as sign-in emails. They belong to each person, not to the shop, and each one is deleted 30 days after it was written.",
  },
];

/** Every table name the export knows about, included or left out on purpose. */
export const KNOWN_TABLES: readonly string[] = [...INCLUDED, ...LEFT_OUT].map((t) => t.table);

/** The most rows one export will hold. Larger shops get a plain message instead. */
export const MAX_EXPORT_ROWS = 200_000;
/** The most text one export will hold, so it can never run the server out of memory. */
export const MAX_EXPORT_BYTES = 100 * 1024 * 1024;
/** Rows read from the database at a time. */
export const PAGE_ROWS = 1000;
