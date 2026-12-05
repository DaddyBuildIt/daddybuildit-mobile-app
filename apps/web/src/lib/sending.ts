/**
 * Sending a quote and its private links: the shapes the API sends and the
 * plain wording shared by the screens and the server. No money math here.
 */

/** A link token: 32 random bytes from randomToken(), base64url, so exactly 43 characters. */
export const LINK_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** A link as the maker sees it: dates and a state only. Never its token or hash. */
export interface LinkView {
  versionNo: number;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  state: LinkState;
}

export type LinkState = "live" | "expired" | "turned_off";

export const LINK_STATE_LABEL: Record<LinkState, string> = {
  live: "Working",
  expired: "Ended",
  turned_off: "Turned off",
};

/**
 * A new link, in the answer to sending a quote or making a link. `url` is
 * the full link, shown to the maker this once. A repeat of the same call
 * (same Idempotency-Key) gets `url: null` and `shownNow: false`: the token is
 * never stored, so it cannot be shown again.
 */
export interface NewLink {
  url: string | null;
  expiresAt: string;
  shownNow: boolean;
}

/** How a sent quote was settled, for the maker's screen. */
export interface ApprovalView {
  typedName: string;
  approvedAt: string;
  versionNo: number;
}

export type ClosedOutcome = "approved" | "declined" | "cancelled";

export interface ClosedByHandView {
  outcome: ClosedOutcome;
  at: string;
  /** The name (or email) of the person in the shop who did it, if they still exist. */
  by: string | null;
}

/** Everything the sent-quote screen shows beyond the quote itself. */
export interface SentInfo {
  sentAt: string | null;
  links: LinkView[];
  approval: ApprovalView | null;
  closedByHand: ClosedByHandView | null;
  /** True when a job was already made from this quote. */
  hasJob: boolean;
  /** The job's id when there is one, so the screen can open it. */
  jobId: string | null;
}

/** The plain line under the approve button. */
export const RECORDED_NOTE =
  "When you approve, we record the name you type, the time, and the device and network address you used.";

/** The one message for a link that is unknown, ended, turned off or replaced. */
export const INACTIVE_LINK = "This link is not active. Ask the shop for a new one.";
