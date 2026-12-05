import "server-only";
import { sha256Hex, withPublic } from "@benchbook/db";
import { isIP } from "node:net";
import { getDb } from "./db";
import { LINK_TOKEN } from "@/lib/sending";

/**
 * The customer's side: reading one quote by its link and approving it. Both
 * go through `withPublic` (role bb_public), which can call exactly the two
 * database functions and nothing else. The token is hashed here and only
 * the hash goes to the database. The token is never logged, put in an event
 * or put in an error message.
 *
 * A malformed token is answered here, without touching the database, in
 * exactly the same way as an unknown, ended, turned-off or replaced one.
 */

export interface PublicLine {
  description: string;
  quantity: number | string | null;
  unit: string | null;
}

/** Exactly what the customer's page may show. No id of any kind. */
export interface PublicQuote {
  shopName: string;
  title: string;
  lines: PublicLine[];
  totalCents: number;
  depositCents: number;
  paymentLink: string | null;
  approvalWording: string;
  fingerprint: string;
  linkExpiresAt: string;
  approvedAt: string | null;
  /**
   * Whether an approval through this link would be accepted right now. The
   * database answers it with the rule approving uses, so the page shows the
   * Approve form only when it can work. A yes or no, nothing about the shop.
   */
  canApprove: boolean;
  /**
   * True when the customer has not approved this version themselves but the
   * shop settled it by hand (the customer said yes in person). A yes or no.
   */
  approvedByShop: boolean;
  /** The shop's time zone (an IANA name), for showing the times above the way the shop would. */
  shopTimeZone: string;
  /**
   * For a change to a job the customer already said yes to: the maker's reason
   * and the total before the change. Null for a first quote.
   */
  change: { reason: string; earlierTotalCents: number } | null;
}

/** True when the text has the shape of a link token. Says nothing about whether it works. */
export const isTokenShape = (token: unknown): token is string =>
  typeof token === "string" && LINK_TOKEN.test(token);

/** Database trouble without its message (which can hold values): name and code only. */
function logFailure(what: string, error: unknown): void {
  const e = error as { name?: string; code?: string } | null;
  console.error(`[public] ${what} failed`, {
    name: e?.name,
    code: typeof e?.code === "string" ? e.code : undefined,
  });
}

/** The cleaned quote behind a link, or null for any link that is not working. */
export async function readPublicQuote(token: string): Promise<PublicQuote | null> {
  if (!isTokenShape(token)) return null;
  const db = await getDb();
  let rows;
  try {
    rows = await withPublic(db, async (tx) => {
      const r = await tx.query<{
        shop_name: string;
        quote_title: string;
        lines: { description: string; quantity?: number | string | null; unit?: string | null }[];
        total_cents: number;
        deposit_cents: number;
        payment_link: string | null;
        consent_wording: string;
        fingerprint: string;
        link_expires_at: Date;
        approved_at: Date | null;
        shop_time_zone: string;
        change_reason: string | null;
        earlier_total_cents: number | null;
        can_approve: boolean;
        approved_by_shop: boolean;
      }>(
        `select shop_name, quote_title, lines, total_cents, deposit_cents, payment_link,
                consent_wording, fingerprint, link_expires_at, approved_at, shop_time_zone,
                change_reason, earlier_total_cents, can_approve, approved_by_shop
           from app.public_quote_by_token_hash($1)`,
        [sha256Hex(token)],
      );
      return r.rows;
    });
  } catch (error) {
    logFailure("reading a quote", error);
    throw new Error("The quote could not be read.");
  }
  const row = rows[0];
  if (!row) return null;
  return {
    shopName: row.shop_name,
    title: row.quote_title,
    lines: (Array.isArray(row.lines) ? row.lines : []).map((l) => ({
      description: String(l.description),
      quantity: l.quantity ?? null,
      unit: l.unit ?? null,
    })),
    totalCents: row.total_cents,
    depositCents: row.deposit_cents,
    paymentLink: row.payment_link,
    approvalWording: row.consent_wording,
    fingerprint: row.fingerprint,
    linkExpiresAt: row.link_expires_at.toISOString(),
    approvedAt: row.approved_at ? row.approved_at.toISOString() : null,
    canApprove: row.can_approve === true,
    approvedByShop: row.approved_by_shop === true,
    shopTimeZone: row.shop_time_zone,
    change:
      row.change_reason !== null && row.earlier_total_cents !== null
        ? { reason: row.change_reason, earlierTotalCents: row.earlier_total_cents }
        : null,
  };
}

export type ApproveStatus =
  "approved" | "already_approved" | "not_found" | "fingerprint_mismatch" | "invalid_name";

/** A network address the database can store, or null (never a made-up one). */
export function storableAddress(address: string): string | null {
  return isIP(address) ? address : null;
}

/** Records the customer's approval through the database's own function. */
export async function approvePublicQuote(input: {
  token: string;
  fingerprint: string;
  typedName: string;
  address: string;
  device: string | null;
}): Promise<{ status: ApproveStatus; approvedAt: string | null }> {
  if (!isTokenShape(input.token)) return { status: "not_found", approvedAt: null };
  const db = await getDb();
  try {
    const r = await withPublic(db, (tx) =>
      tx.query<{ status: ApproveStatus; approved_at: Date | null }>(
        "select status, approved_at from app.approve_public_quote($1, $2, $3, $4::inet, $5)",
        [
          sha256Hex(input.token),
          input.fingerprint,
          input.typedName,
          storableAddress(input.address),
          input.device ? input.device.slice(0, 500) : null,
        ],
      ),
    );
    const row = r.rows[0]!;
    return {
      status: row.status,
      approvedAt: row.approved_at ? row.approved_at.toISOString() : null,
    };
  } catch (error) {
    logFailure("approving a quote", error);
    throw new Error("The approval could not be recorded.");
  }
}
