import "server-only";
import type { Db } from "@benchbook/db";
import {
  computeChangeFollowUps,
  computeFollowUps,
  computeThisWeek,
  type ThisWeekResult,
  type WaitingQuote,
} from "@benchbook/engine";
import type { ChangeFollowUpView, FollowUpView } from "@/lib/numbers";
import { getShopRate } from "@/server/shop-rate";
import { readFinishedJobIds } from "./booked";
import { readClosedJobs } from "./closed-jobs";
import { readRunningJobs, readWaitingChanges } from "./watch";

/**
 * The week on Today, and the quotes to follow up. A few cheap queries: this
 * week's time entries, the sent quotes still waiting, the ids of finished jobs
 * and the close-outs of the last 90 days. The engine does all the counting,
 * adding and dividing. Rows come through the caller's transaction, so row
 * security keeps one shop from another.
 */

export const WEEK_DAYS = 7;
export const HOUR_PAID_DAYS = 90;

interface WaitingRow extends WaitingQuote {
  title: string;
  customerName: string | null;
}

/**
 * Quotes still waiting on the customer: the newest sent version's price and
 * send time, and when the customer last opened that version and how many
 * times (over all its links, since the maker can make a new link for the same
 * version). A quote that has a job is not waiting, even while a change to the
 * job is out with the customer: the work is won, and the change shows on the
 * job's own page.
 */
async function readWaiting(tx: Db, shopId: string): Promise<WaitingRow[]> {
  const r = await tx.query<{
    id: string;
    title: string;
    customer_name: string | null;
    price_cents: number;
    sent_ms: string;
    last_opened_ms: string | null;
    times_opened: string;
  }>(
    `select q.id, q.title, c.name as customer_name, v.price_cents,
            (extract(epoch from v.sent_at) * 1000)::bigint::text as sent_ms,
            (extract(epoch from o.last_opened_at) * 1000)::bigint::text as last_opened_ms,
            o.times_opened::text as times_opened
       from app.quotes q
       left join app.customers c on c.org_id = q.org_id and c.id = q.customer_id
       join lateral (
         select id, price_cents, sent_at from app.quote_versions
          where org_id = q.org_id and quote_id = q.id and sent_at is not null
          order by version_no desc limit 1
       ) v on true
       join lateral (
         select max(l.last_opened_at) as last_opened_at,
                coalesce(sum(l.times_opened), 0) as times_opened
           from app.share_links l
          where l.org_id = q.org_id and l.quote_version_id = v.id
       ) o on true
      where q.org_id = $1 and q.status = 'sent'
        and not exists (select 1 from app.jobs j where j.org_id = q.org_id and j.quote_id = q.id)
      order by v.sent_at, q.id`,
    [shopId],
  );
  return r.rows.map((q) => ({
    id: q.id,
    title: q.title,
    customerName: q.customer_name,
    priceCents: q.price_cents,
    sentAtMs: Number(q.sent_ms),
    lastOpenedAtMs: q.last_opened_ms === null ? null : Number(q.last_opened_ms),
    timesOpened: Number(q.times_opened),
  }));
}

/**
 * Quotes sent more than 5 days ago with no answer, oldest first, with who they
 * are for and whether the customer has opened them (`opened`, `timesOpened`,
 * `daysSinceOpened`), so a screen can say "opened 3 days ago, no answer" or
 * "not opened yet".
 */
export async function followUpsFor(tx: Db, shopId: string, nowMs = Date.now()) {
  const waiting = await readWaiting(tx, shopId);
  const result = computeFollowUps({ quotes: waiting, nowMs });
  const byId = new Map(waiting.map((q) => [q.id, q]));
  const quotes: FollowUpView[] = result.quotes.map((q) => ({
    ...q,
    title: byId.get(q.id)?.title ?? "",
    customerName: byId.get(q.id)?.customerName ?? null,
  }));
  // A change to a job that waits is its own list. Its money is only the difference to the
  // price the job is on, and is never part of the quotes' count or value.
  const waitingChanges = await readWaitingChanges(tx, shopId);
  const late = computeChangeFollowUps({ changes: waitingChanges, nowMs });
  const changeById = new Map(waitingChanges.map((c) => [c.id, c]));
  const changes: ChangeFollowUpView[] = late.changes.map((c) => ({
    ...c,
    title: changeById.get(c.id)?.title ?? "",
    customerName: changeById.get(c.id)?.customerName ?? null,
  }));
  return {
    count: result.count,
    valueCents: result.valueCents,
    quotes,
    changes,
    changesDifferenceCents: late.differenceCents,
  };
}

/** What Today's strip shows. */
export async function thisWeek(
  tx: Db,
  shop: { id: string; timeZone: string },
  nowMs = Date.now(),
): Promise<ThisWeekResult> {
  const entries = await tx.query<{ minutes: number }>(
    `select t.minutes
       from app.time_entries t
      where t.org_id = $1 and t.replaced_by_id is null
        and coalesce(t.started_at, t.created_at) <= now()
        and coalesce(t.started_at, t.created_at) > now() - make_interval(days => $2::int)`,
    [shop.id, WEEK_DAYS],
  );
  const rate = await getShopRate(tx, shop.id);
  return computeThisWeek({
    nowMs,
    loggedMinutes: entries.rows.map((e) => Number(e.minutes)),
    waitingQuotes: await readWaiting(tx, shop.id),
    finishedJobIds: await readFinishedJobIds(tx, shop.id),
    closedJobs: await readClosedJobs(tx, shop.id, shop.timeZone, HOUR_PAID_DAYS),
    shopRateCents: rate?.rateCents ?? null,
    runningJobs: await readRunningJobs(tx, shop.id),
    waitingChanges: await readWaitingChanges(tx, shop.id),
  });
}
