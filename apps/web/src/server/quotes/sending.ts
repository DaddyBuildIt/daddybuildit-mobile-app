import "server-only";
import { randomToken, sha256Hex, type Db } from "@benchbook/db";
import { formatCents, type LostReason, type QuoteInput } from "@benchbook/engine";
import type { CustomerCopy, CustomerLine, QuoteStatus } from "@/lib/quotes";
import type {
  ApprovalView,
  ClosedByHandView,
  ClosedOutcome,
  LinkState,
  LinkView,
  SentInfo,
} from "@/lib/sending";
export { LINK_TOKEN } from "@/lib/sending";
import { ApiError } from "@/server/api";
import { getConfig } from "@/server/config";
import { recordEvent } from "@/server/events";
import { customerCopy } from "./customer-copy";
import { quoteFingerprint } from "./fingerprint";
import { notDropped } from "./live";
import {
  changeOfVersion,
  currentShopRateCents,
  insertVersion,
  noShopRate,
  priceInput,
} from "./store";

/**
 * Sending a quote, its private links, new versions and settling a quote by
 * hand. Each function runs inside the caller's one transaction (`run`), as
 * the signed-in person, and writes and filters by the shop's id.
 *
 * The link's token is made here, shown once in the answer, and never
 * stored: the database keeps only sha256Hex(token). It never goes in an
 * event, a log or an error message.
 */

/** The full link for a token, built from APP_URL (never from a request header). */
export function linkUrl(token: string): string {
  return `${getConfig().appUrl}/q/${token}`;
}

/** The approval wording the customer is shown and agrees to. Stored with the copy and the approval. */
export function approvalWording(copy: CustomerCopy): string {
  if (copy.change) {
    // A change to a job: the job's deposit stays as it was, so none is named.
    return `By typing my name and tapping Approve, I accept this change to ${copy.title} from ${copy.shopName}. The new price is ${formatCents(copy.totalCents)}, in place of ${formatCents(copy.change.earlierTotalCents)}.`;
  }
  const deposit =
    copy.depositCents > 0 ? `, with a deposit of ${formatCents(copy.depositCents)} to start` : "";
  return `By typing my name and tapping Approve, I accept this quote from ${copy.shopName} for ${copy.title}, at a price of ${formatCents(copy.totalCents)}${deposit}.`;
}

/** The customer's lines as stored in the copy: only the keys that have a value. */
function storedLines(lines: readonly CustomerLine[]) {
  return lines.map((l) => {
    const line: { description: string; quantity?: number; unit?: string } = {
      description: l.description,
    };
    if (l.quantity !== null && l.quantity !== undefined) line.quantity = l.quantity;
    if (l.unit) line.unit = l.unit;
    return line;
  });
}

const notFound = () => new ApiError(404, "not_found", "We could not find that quote.");

interface LockedQuote {
  id: string;
  title: string;
  status: QuoteStatus;
}

interface NewestVersion {
  id: string;
  version_no: number;
  engine_input: QuoteInput;
  customer_lines: CustomerLine[];
  price_cents: number;
  deposit_cents: number;
  fingerprint: string;
  sent_at: Date | null;
}

/**
 * The quote row, locked for this transaction, or null when it is not this shop's.
 * Every change to a quote, and to a job's change orders, takes this lock first
 * (then the job's), as the customer's approval does, so they take turns.
 */
export async function lockQuote(
  tx: Db,
  shopId: string,
  quoteId: string,
): Promise<LockedQuote | null> {
  const r = await tx.query<LockedQuote>(
    "select id, title, status from app.quotes where id = $1 and org_id = $2 for update",
    [quoteId, shopId],
  );
  return r.rows[0] ?? null;
}

async function newestVersion(tx: Db, shopId: string, quoteId: string): Promise<NewestVersion> {
  const r = await tx.query<NewestVersion>(
    `select v.id, v.version_no, v.engine_input, v.customer_lines, v.price_cents, v.deposit_cents,
            v.fingerprint, v.sent_at
       from app.quote_versions v where v.quote_id = $1 and v.org_id = $2 and ${notDropped("v")}
      order by v.version_no desc limit 1`,
    [quoteId, shopId],
  );
  const v = r.rows[0];
  if (!v) throw notFound();
  return v;
}

/** Inserts a share link for a sent version. Returns the token (shown once) and its end. */
async function insertLink(
  tx: Db,
  shopId: string,
  versionId: string,
  validDays: number,
): Promise<{ token: string; expiresAt: string }> {
  const token = randomToken();
  const r = await tx.query<{ expires_at: Date }>(
    `insert into app.share_links (org_id, quote_version_id, token_hash, expires_at)
     values ($1, $2, $3, now() + make_interval(days => $4::int))
     returning expires_at`,
    [shopId, versionId, sha256Hex(token), validDays],
  );
  return { token, expiresAt: r.rows[0]!.expires_at.toISOString() };
}

/** Turns off every working link of the quote's versions. Returns how many were turned off. */
export async function revokeLinks(
  tx: Db,
  shopId: string,
  quoteId: string,
  exceptVersionId?: string,
): Promise<number> {
  const r = await tx.query(
    `update app.share_links l set revoked_at = now()
      where l.org_id = $1 and l.revoked_at is null and l.expires_at > now()
        and l.quote_version_id in (
          select v.id from app.quote_versions v
           where v.org_id = $1 and v.quote_id = $2 and ($3::uuid is null or v.id <> $3::uuid)
        )`,
    [shopId, quoteId, exceptVersionId ?? null],
  );
  return r.rowCount;
}

async function shopSettings(tx: Db, shopId: string) {
  const r = await tx.query<{ name: string; payment_link: string | null; quote_valid_days: number }>(
    "select name, payment_link, quote_valid_days from app.organizations where id = $1",
    [shopId],
  );
  return r.rows[0]!;
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export interface SendOutcome {
  token: string;
  expiresAt: string;
  versionNo: number;
}

/**
 * Sends the newest version, following "Sending a quote" in
 * packages/db/README.md. Only a draft can be sent, only while the quote is a
 * draft, and only when the stored fingerprint still matches the stored
 * contents and the fingerprint the maker previewed. Returns null when the
 * quote is not this shop's.
 */
export async function sendQuote(
  tx: Db,
  shopId: string,
  quoteId: string,
  previewedFingerprint: string,
): Promise<SendOutcome | null> {
  const quote = await lockQuote(tx, shopId, quoteId);
  if (!quote) return null;
  const v = await newestVersion(tx, shopId, quoteId);
  if (v.sent_at !== null) {
    throw new ApiError(
      409,
      "already_sent",
      "This quote was already sent. You can make a new link, or change the quote.",
    );
  }
  if (quote.status !== "draft") {
    throw new ApiError(
      409,
      "not_sendable",
      quote.status === "approved"
        ? "Your customer already approved this quote, so it cannot be sent again."
        : "This quote is closed, so it cannot be sent.",
    );
  }

  // Recompute the fingerprint from what is stored. A mismatch means the stored
  // contents are not what was priced and fingerprinted: send nothing.
  const recomputed = quoteFingerprint({
    input: v.engine_input,
    title: quote.title,
    customerLines: v.customer_lines,
    priceCents: v.price_cents,
    depositCents: v.deposit_cents,
  });
  if (recomputed !== v.fingerprint) {
    throw new ApiError(
      409,
      "fingerprint_mismatch",
      "Something in this quote does not match what was saved, so we did not send it. Open the quote, check it, and try again.",
    );
  }
  if (previewedFingerprint !== v.fingerprint) {
    throw new ApiError(
      409,
      "quote_changed",
      "This quote changed since you looked at the preview. Look at it again, then send it.",
    );
  }
  if (v.price_cents <= 0) {
    throw new ApiError(
      409,
      "nothing_to_send",
      "This quote comes to $0.00. Add materials or time before you send it.",
    );
  }

  const shop = await shopSettings(tx, shopId);
  const change = await changeOfVersion(tx, shopId, v.id);
  const copy = customerCopy({
    shopName: shop.name,
    title: quote.title,
    customerLines: v.customer_lines,
    priceCents: v.price_cents,
    depositCents: v.deposit_cents,
    change: change ? { reason: change.reason, earlierTotalCents: change.earlierTotalCents } : null,
  });

  await tx.query("update app.quote_versions set sent_at = now() where id = $1 and org_id = $2", [
    v.id,
    shopId,
  ]);
  await tx.query("update app.quotes set status = 'sent' where id = $1 and org_id = $2", [
    quoteId,
    shopId,
  ]);
  // A customer can never approve a version this one replaces.
  await revokeLinks(tx, shopId, quoteId, v.id);
  await tx.query(
    `insert into app.public_quotes
       (org_id, quote_version_id, shop_name, quote_title, lines, total_cents, deposit_cents,
        payment_link, consent_wording, fingerprint, change_reason, earlier_total_cents)
     values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12)`,
    [
      shopId,
      v.id,
      copy.shopName,
      copy.title,
      JSON.stringify(storedLines(copy.lines)),
      copy.totalCents,
      copy.depositCents,
      shop.payment_link,
      approvalWording(copy),
      v.fingerprint,
      copy.change?.reason ?? null,
      copy.change?.earlierTotalCents ?? null,
    ],
  );
  const link = await insertLink(tx, shopId, v.id, shop.quote_valid_days);
  await recordEvent(tx, shopId, "quote_sent", {
    version_no: v.version_no,
    line_count: v.customer_lines.length,
    has_deposit: v.deposit_cents > 0,
    has_payment_link: shop.payment_link !== null,
    valid_days: shop.quote_valid_days,
    is_change: change !== null,
  });
  return { ...link, versionNo: v.version_no };
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

/** A new link for the newest version, when it is sent and the quote is sent or approved. */
export async function makeLink(
  tx: Db,
  shopId: string,
  quoteId: string,
): Promise<{ token: string; expiresAt: string } | null> {
  const quote = await lockQuote(tx, shopId, quoteId);
  if (!quote) return null;
  const v = await newestVersion(tx, shopId, quoteId);
  if (v.sent_at === null) {
    throw new ApiError(409, "quote_not_sent", "Send this quote first. Sending it makes a link.");
  }
  if (quote.status !== "sent" && quote.status !== "approved") {
    throw new ApiError(409, "quote_closed", "This quote is closed, so it cannot have a new link.");
  }
  const shop = await shopSettings(tx, shopId);
  const link = await insertLink(tx, shopId, v.id, shop.quote_valid_days);
  await recordEvent(tx, shopId, "quote_link_made", { version_no: v.version_no });
  return link;
}

/** Turns off every working link of the quote. Returns the count, or null when not this shop's. */
export async function turnOffLinks(
  tx: Db,
  shopId: string,
  quoteId: string,
): Promise<number | null> {
  const quote = await lockQuote(tx, shopId, quoteId);
  if (!quote) return null;
  const count = await revokeLinks(tx, shopId, quoteId);
  await recordEvent(tx, shopId, "quote_links_turned_off", { count });
  return count;
}

/** The quote's links, newest first: dates and a state only. */
export async function listLinks(tx: Db, shopId: string, quoteId: string): Promise<LinkView[]> {
  const r = await tx.query<{
    version_no: number;
    created_at: Date;
    expires_at: Date;
    revoked_at: Date | null;
    state: LinkState;
  }>(
    `select v.version_no, l.created_at, l.expires_at, l.revoked_at,
            case when l.revoked_at is not null then 'turned_off'
                 when l.expires_at <= now() then 'expired'
                 else 'live' end as state
       from app.share_links l
       join app.quote_versions v on v.org_id = l.org_id and v.id = l.quote_version_id
      where l.org_id = $1 and v.quote_id = $2
      order by l.created_at desc, l.expires_at desc`,
    [shopId, quoteId],
  );
  return r.rows.map((row) => ({
    versionNo: row.version_no,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
    state: row.state,
  }));
}

// ---------------------------------------------------------------------------
// Changing a sent quote
// ---------------------------------------------------------------------------

/**
 * Was a job started from this quote? True only for this shop's own quote. An
 * id that is not an id is simply "no": the route answers 404 for it itself.
 */
export async function quoteHasJob(tx: Db, shopId: string, quoteId: string): Promise<boolean> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(quoteId))
    return false;
  const job = await tx.query("select 1 from app.jobs where quote_id = $1 and org_id = $2", [
    quoteId,
    shopId,
  ]);
  return job.rowCount > 0;
}

/**
 * A quote with a job changes only through the job's change actions ("Change
 * this job" on the job's page), so the job is measured against the right
 * version. `what` finishes "so it cannot be ...".
 */
async function refuseWithJob(tx: Db, shopId: string, quoteId: string, what: string) {
  const job = await tx.query("select 1 from app.jobs where quote_id = $1 and org_id = $2", [
    quoteId,
    shopId,
  ]);
  if (job.rowCount > 0) {
    throw new ApiError(
      409,
      "has_job",
      `A job was started from this quote, so it cannot be ${what}. Open the job and use Change this job, or drop the change there.`,
    );
  }
}

/**
 * Starts a new draft version copied from the sent newest version, repriced
 * at the shop's current rate by the server's pricing. The sent version is
 * never touched. The quote goes back to draft and its working links are
 * turned off at once, so the customer can never approve the version being
 * replaced. Returns the new version number, or null when not this shop's.
 */
export async function startNewVersion(
  tx: Db,
  shopId: string,
  quoteId: string,
): Promise<{ versionNo: number; linksTurnedOff: number } | null> {
  const quote = await lockQuote(tx, shopId, quoteId);
  if (!quote) return null;
  await refuseWithJob(tx, shopId, quoteId, "changed here");
  const v = await newestVersion(tx, shopId, quoteId);
  if (v.sent_at === null) {
    throw new ApiError(409, "already_draft", "This quote is already a draft you can change.");
  }
  if (quote.status !== "sent" && quote.status !== "declined") {
    throw new ApiError(
      409,
      "quote_closed",
      quote.status === "approved"
        ? "This quote was approved, so it cannot be changed now."
        : "This quote is closed, so it cannot be changed.",
    );
  }
  const rate = await currentShopRateCents(tx, shopId);
  if (rate === null) throw noShopRate();

  const priced = priceInput({ ...v.engine_input, shopRateCents: rate });
  await insertVersion(tx, shopId, quoteId, quote.title, v.customer_lines, priced);
  const linksTurnedOff = await revokeLinks(tx, shopId, quoteId);
  // A declined quote that is changed is open again, so why it was lost no longer holds.
  await tx.query(
    "update app.quotes set status = 'draft', lost_reason = null where id = $1 and org_id = $2",
    [quoteId, shopId],
  );
  const n = await tx.query<{ version_no: number }>(
    "select max(version_no)::int as version_no from app.quote_versions where quote_id = $1 and org_id = $2",
    [quoteId, shopId],
  );
  const versionNo = n.rows[0]!.version_no;
  await recordEvent(tx, shopId, "quote_version_started", {
    version_no: versionNo,
    repriced: rate !== v.engine_input.shopRateCents,
    links_turned_off: linksTurnedOff,
  });
  return { versionNo, linksTurnedOff };
}

// ---------------------------------------------------------------------------
// Settling a quote by hand
// ---------------------------------------------------------------------------

/**
 * Marks a quote approved (the customer said yes in person), declined or
 * cancelled. The database lets the shop change only the quote's status: an
 * approval row is written only by the customer's own approval, so a
 * by-hand approval is the status alone, and the audit log (written by the
 * database) records who changed it and when. No approval row is faked.
 *
 * - approved: only a sent quote. Its links keep working, so the customer
 *   can still see the quote, pay the deposit and approve it themselves. When
 *   the sent version is a change to a job, the job moves to it now.
 * - declined: only a sent quote with no job. Its links are turned off.
 * - cancelled: a quote that was sent at least once and is not already
 *   closed, and has no job. Its links are turned off.
 *
 * A quote with a job is never declined or cancelled here (409 `has_job`): a
 * change the customer said no to is dropped from the job's page instead, and
 * the job itself is cancelled there. So a lost reason is only ever on a quote
 * with no job.
 *
 * `lostReason` is stored with "declined" (the route refuses it with any other
 * outcome). Any other outcome clears it, so a declined quote later cancelled
 * keeps no reason (the database allows one only on a declined quote).
 */
export async function closeByHand(
  tx: Db,
  shopId: string,
  quoteId: string,
  outcome: ClosedOutcome,
  lostReason: LostReason | null = null,
): Promise<{ from: QuoteStatus } | null> {
  const quote = await lockQuote(tx, shopId, quoteId);
  if (!quote) return null;
  const v = await newestVersion(tx, shopId, quoteId);
  const everSent = await tx.query(
    "select 1 from app.quote_versions where quote_id = $1 and org_id = $2 and sent_at is not null limit 1",
    [quoteId, shopId],
  );
  if (everSent.rowCount === 0) {
    throw new ApiError(
      409,
      "quote_not_sent",
      "This quote was never sent. You can delete it instead.",
    );
  }

  if (outcome === "declined") await refuseWithJob(tx, shopId, quoteId, "marked declined");
  if (outcome === "cancelled") await refuseWithJob(tx, shopId, quoteId, "cancelled");

  if (outcome === "approved" || outcome === "declined") {
    if (quote.status !== "sent" || v.sent_at === null) {
      throw new ApiError(
        409,
        "quote_not_open",
        quote.status === "approved"
          ? "This quote is already approved."
          : "Only a quote that is waiting on your customer can be marked this way.",
      );
    }
  } else {
    if (!["draft", "sent", "approved", "declined"].includes(quote.status)) {
      throw new ApiError(409, "quote_closed", "This quote is already closed.");
    }
  }

  await tx.query(
    "update app.quotes set status = $3, lost_reason = $4 where id = $1 and org_id = $2",
    [quoteId, shopId, outcome, outcome === "declined" ? lostReason : null],
  );
  if (outcome !== "approved") await revokeLinks(tx, shopId, quoteId);
  await recordEvent(tx, shopId, "quote_closed_by_hand", {
    outcome,
    from: quote.status,
    // The reason is a short code from a fixed list, never the maker's words.
    ...(outcome === "declined" && lostReason !== null ? { lost_reason: lostReason } : {}),
  });
  // A change to a job that the customer said yes to in person: the job moves to it now.
  if (outcome === "approved") await moveJobToChange(tx, shopId, v.id, v.version_no, false);
  return { from: quote.status };
}

/**
 * When `versionId` is the version of an open change to a job, marks the change
 * approved and measures the job against that version from now on. Only an open
 * change moves, so doing it twice moves the job once. The caller holds the
 * quote's lock; the database's own approve function does the same for the
 * customer's approval (migration 0007). Returns true when the job moved.
 */
export async function moveJobToChange(
  tx: Db,
  shopId: string,
  versionId: string,
  versionNo: number,
  byCustomer: boolean,
): Promise<boolean> {
  const c = await tx.query<{ job_id: string }>(
    `update app.change_orders set status = 'approved'
      where org_id = $1 and quote_version_id = $2 and status = 'open'
      returning job_id`,
    [shopId, versionId],
  );
  const jobId = c.rows[0]?.job_id;
  if (!jobId) return false;
  await tx.query("update app.jobs set quote_version_id = $3 where id = $1 and org_id = $2", [
    jobId,
    shopId,
    versionId,
  ]);
  await recordEvent(tx, shopId, "change_order_approved", {
    version_no: versionNo,
    by_customer: byCustomer,
  });
  return true;
}

// ---------------------------------------------------------------------------
// Reading what the maker's screen shows
// ---------------------------------------------------------------------------

/** Links, the customer's approval and a by-hand change, for the sent-quote screen. */
export async function getSentInfo(tx: Db, shopId: string, quoteId: string): Promise<SentInfo> {
  const sent = await tx.query<{ sent_at: Date | null }>(
    `select max(sent_at) as sent_at from app.quote_versions where quote_id = $1 and org_id = $2`,
    [quoteId, shopId],
  );
  const a = await tx.query<{ typed_name: string; approved_at: Date; version_no: number }>(
    `select a.typed_name, a.approved_at, v.version_no
       from app.approvals a
       join app.quote_versions v on v.org_id = a.org_id and v.id = a.quote_version_id
      where a.org_id = $1 and v.quote_id = $2
      order by a.approved_at desc limit 1`,
    [shopId, quoteId],
  );
  const approval: ApprovalView | null = a.rows[0]
    ? {
        typedName: a.rows[0].typed_name,
        approvedAt: a.rows[0].approved_at.toISOString(),
        versionNo: a.rows[0].version_no,
      }
    : null;

  // The newest status change made by a person in the shop, from the database's own audit log.
  const q = await tx.query<{ status: QuoteStatus }>(
    "select status from app.quotes where id = $1 and org_id = $2",
    [quoteId, shopId],
  );
  const status = q.rows[0]?.status;
  let closedByHand: ClosedByHandView | null = null;
  if (
    status === "declined" ||
    status === "cancelled" ||
    (status === "approved" && approval === null)
  ) {
    const audit = await tx.query<{ at: Date; actor_user_id: string | null; by: string | null }>(
      `select l.at, l.actor_user_id, coalesce(nullif(btrim(u.name), ''), u.email) as by
         from app.audit_log l
         left join app.users u on u.id = l.actor_user_id
        where l.org_id = $1 and l.table_name = 'quotes' and l.row_id = $2
          and l.action = 'update' and 'status' = any (l.changed_columns)
        order by l.at desc, l.id desc limit 1`,
      [shopId, quoteId],
    );
    const row = audit.rows[0];
    if (row && row.actor_user_id !== null) {
      closedByHand = { outcome: status, at: row.at.toISOString(), by: row.by };
    }
  }

  const job = await tx.query<{ id: string }>(
    "select id from app.jobs where quote_id = $1 and org_id = $2",
    [quoteId, shopId],
  );
  return {
    sentAt: sent.rows[0]?.sent_at ? sent.rows[0].sent_at.toISOString() : null,
    links: await listLinks(tx, shopId, quoteId),
    approval,
    closedByHand,
    hasJob: job.rowCount > 0,
    jobId: job.rows[0]?.id ?? null,
  };
}

/** The quote's newest version in brief, for the preview and send step. Null when not this shop's. */
export async function getSendState(
  tx: Db,
  shopId: string,
  quoteId: string,
): Promise<{
  status: QuoteStatus;
  isDraft: boolean;
  fingerprint: string;
  priceCents: number;
} | null> {
  const r = await tx.query<{
    status: QuoteStatus;
    sent_at: Date | null;
    fingerprint: string;
    price_cents: number;
  }>(
    `select q.status, v.sent_at, v.fingerprint, v.price_cents
       from app.quotes q
       join lateral (
         select lv.sent_at, lv.fingerprint, lv.price_cents from app.quote_versions lv
          where lv.org_id = q.org_id and lv.quote_id = q.id and ${notDropped("lv")}
          order by lv.version_no desc limit 1
       ) v on true
      where q.id = $1 and q.org_id = $2`,
    [quoteId, shopId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    status: row.status,
    isDraft: row.sent_at === null,
    fingerprint: row.fingerprint,
    priceCents: row.price_cents,
  };
}
