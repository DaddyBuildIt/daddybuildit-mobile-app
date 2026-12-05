/**
 * What the customer's page says about where a quote stands. The database
 * decides whether an approval through the link would be accepted
 * (`canApprove`, by the same rule approving uses), so the page never shows a
 * form that can only fail. These are plain words for the customer.
 */

export type Standing =
  /** The customer approved this version themselves. */
  | { kind: "approved" }
  /** Show the form. `note` is set when the shop also marked it approved by hand. */
  | { kind: "form"; note: string | null }
  /** No form: say where things stand. */
  | { kind: "closed"; note: string };

export function standingOf(q: {
  approvedAt: string | null;
  canApprove: boolean;
  approvedByShop: boolean;
  what: "quote" | "change";
}): Standing {
  if (q.approvedAt) return { kind: "approved" };
  const marked = `The shop marked this ${q.what} as approved.`;
  if (q.canApprove) return { kind: "form", note: q.approvedByShop ? marked : null };
  if (q.approvedByShop) return { kind: "closed", note: marked };
  return {
    kind: "closed",
    note: `This ${q.what} is not open for approval right now. Ask the shop if you have questions.`,
  };
}
