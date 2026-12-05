/**
 * Changes to a job, shared by the routes and the screens.
 *
 * A change is a new version of the job's own quote. Where it stands:
 * - `draft`: started, not sent yet. The maker edits it like any draft quote.
 * - `sent`: waiting on the customer.
 * - `approved`: the customer approved it (or the maker marked it approved by
 *   hand), so the job is measured against its version from then on.
 * - `dropped`: it never counts. A sent change that was dropped stays on record;
 *   a draft that was dropped is deleted, so it is not listed.
 */
export type ChangeState = "draft" | "sent" | "approved" | "dropped";

export const CHANGE_STATE_LABEL: Record<ChangeState, string> = {
  draft: "Not sent yet",
  sent: "Waiting on your customer",
  approved: "Approved",
  dropped: "Dropped",
};

/** The longest reason the database keeps. */
export const MAX_CHANGE_REASON = 1000;

export interface ChangeOrderView {
  id: string;
  state: ChangeState;
  /** The quote version that holds the change. */
  versionNo: number;
  /** The version the job had when the change started. */
  previousVersionNo: number;
  /** Why the job changed, in the maker's words. */
  reason: string;
  /** The total of the version the job had when the change started. */
  earlierTotalCents: number;
  /** The total with the change. */
  newTotalCents: number;
  /** newTotalCents - earlierTotalCents, worked by the engine. Below zero when it went down. */
  differenceCents: number;
  createdAt: string;
  /** When it was approved or dropped. Null while it is open. */
  decidedAt: string | null;
}

/** The change that is still open (draft or sent), if there is one. */
export function openChange(changes: readonly ChangeOrderView[]): ChangeOrderView | null {
  return changes.find((c) => c.state === "draft" || c.state === "sent") ?? null;
}
