/** What the activity list shows, shared by the route and the screen. */
export interface ActivityView {
  id: string;
  /** ISO time (UTC). Screens show it in the shop's time zone. */
  at: string;
  /** Who did it: a name, "You" is decided by the screen from `isYou`. */
  who: string;
  isYou: boolean;
  /** A whole sentence in plain words, without the name, such as "added a customer". */
  what: string;
}

const NOUN: Record<string, { one: string; label: string }> = {
  organizations: { one: "your shop's settings", label: "shop settings" },
  memberships: { one: "who belongs to the shop", label: "a team member" },
  rate_settings: { one: "your shop rate", label: "the shop rate" },
  customers: { one: "a customer", label: "a customer" },
  quotes: { one: "a quote", label: "a quote" },
  quote_versions: { one: "a quote version", label: "a quote version" },
  share_links: { one: "a customer link", label: "a customer link" },
  public_quotes: { one: "the customer's copy of a quote", label: "the customer's copy" },
  approvals: { one: "a quote approval", label: "an approval" },
  jobs: { one: "a job", label: "a job" },
  expenses: { one: "a job cost", label: "a job cost" },
  change_orders: { one: "a change to a job", label: "a change to a job" },
  closeouts: { one: "a finished job's results", label: "a close-out" },
  suggestions: { one: "a suggestion", label: "a suggestion" },
  subscriptions: { one: "your plan", label: "your plan" },
  privacy_requests: { one: "a privacy request", label: "a privacy request" },
  exports: { one: "an export of your data", label: "an export" },
  files: { one: "a file", label: "a file" },
};

/** One entry in plain words, for example "added a customer". Never shows values; the log holds none. */
export function describeActivity(
  action: string,
  table: string,
  changedColumns: readonly string[],
): string {
  if (table === "exports" && action === "insert") return "exported everything";
  if (table === "approvals" && action === "insert") return "approved a quote";
  const noun = NOUN[table] ?? { one: "a record", label: "a record" };
  switch (action) {
    case "insert":
      return `added ${noun.one}`;
    case "delete":
      return `deleted ${noun.one}`;
    default: {
      const n = changedColumns.length;
      return n > 0
        ? `changed ${noun.one} (${n} ${n === 1 ? "detail" : "details"})`
        : `changed ${noun.one}`;
    }
  }
}
