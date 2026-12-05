import "server-only";
import type { Db } from "@benchbook/db";
import type { CustomerSource, LostReason, QuoteFigures, QuoteState } from "@benchbook/engine";
import { notDropped } from "@/server/quotes/live";

/**
 * The shop's quotes that were sent, as the engine reads them: status, kind of
 * work, the price, when it was first sent and when the customer said yes.
 *
 * A quote that is still waiting is always listed. The others are listed when
 * they were first sent inside the period.
 *
 * How a quote ended is `quoteOutcomeSql` below, the one rule every screen
 * that counts quotes reads. A quote that has a job is won, whatever its status
 * says, unless the job was cancelled: then the quote counts as cancelled (not
 * won and not lost). While a change to the job is being written or is waiting
 * for the customer, the quote itself is a draft or sent again (see
 * server/jobs/change-orders.ts), but the work was won when the job started,
 * and its price is the price of the version the job is on. A quote with no
 * job takes the price of its newest sent version. The version of a dropped
 * change never counts.
 *
 * "When the customer said yes" is the customer's own first approval. A quote
 * the maker marked approved by hand has no approval row, so the time of that
 * change (the quote's last update) stands in. Either way it is never later
 * than the moment the job started: a later change to the job moves the
 * quote's last update and can add an approval, and neither is the first yes.
 *
 * Each quote also carries why it was lost (only a declined quote with no job
 * has one, and a quote with a job is won here) and where its customer came
 * from (null with no customer, or none given), for the engine's
 * `computeLostReasons` and `computeWinsBySource`.
 */
export interface QuoteRowFigures extends QuoteFigures {
  lostReason: LostReason | null;
  customerSource: CustomerSource | null;
}

/**
 * How a sent quote ended, as SQL over the quote `q` and its job `j` (a left
 * join, so `j.id` is null for a quote with no job). Used by Your numbers
 * (and through it the sources and lost reasons) and by a customer's history,
 * so they always agree:
 * - no job: the quote's own status;
 * - a job that was cancelled: 'cancelled'. The customer said yes, but the work
 *   was called off, so it is neither won money nor a lost quote, and stays out
 *   of the win rate. A job is cancelled only by the maker, from the job's page,
 *   and the quote's own status is left as it was (approved);
 * - any other job: 'approved' (won), even while a change to the job has put
 *   the quote back to draft or sent.
 */
export const quoteOutcomeSql = (q: string, j: string) =>
  `case when ${j}.id is null then ${q}.status
        when ${j}.status = 'cancelled' then 'cancelled'
        else 'approved' end`;

export async function readQuotes(
  tx: Db,
  shopId: string,
  periodDays: number | null,
): Promise<QuoteRowFigures[]> {
  const r = await tx.query<{
    status: QuoteState;
    kind_id: string | null;
    kind_name: string | null;
    price_cents: number;
    first_sent_ms: string;
    approved_ms: string | null;
    lost_reason: LostReason | null;
    customer_source: CustomerSource | null;
  }>(
    `select ${quoteOutcomeSql("q", "j")} as status,
            q.job_type_id as kind_id, t.name as kind_name, v.price_cents,
            case when j.id is null then q.lost_reason end as lost_reason,
            cu.source as customer_source,
            (extract(epoch from f.first_sent) * 1000)::bigint::text as first_sent_ms,
            case when j.id is not null or q.status = 'approved'
                 then (extract(epoch from least(coalesce(a.approved_at, q.updated_at), j.created_at))
                       * 1000)::bigint::text
            end as approved_ms
       from app.quotes q
       left join app.jobs j on j.org_id = q.org_id and j.quote_id = q.id
       left join app.job_types t on t.org_id = q.org_id and t.id = q.job_type_id
       left join app.customers cu on cu.org_id = q.org_id and cu.id = q.customer_id
       join lateral (
         select sv.price_cents from app.quote_versions sv
          where sv.org_id = q.org_id and sv.quote_id = q.id
            and case when j.id is not null then sv.id = j.quote_version_id
                     else sv.sent_at is not null and ${notDropped("sv")} end
          order by sv.version_no desc limit 1
       ) v on true
       join lateral (
         select min(sent_at) as first_sent from app.quote_versions
          where org_id = q.org_id and quote_id = q.id and sent_at is not null
       ) f on true
       left join lateral (
         select min(ap.approved_at) as approved_at
           from app.approvals ap
           join app.quote_versions av on av.org_id = ap.org_id and av.id = ap.quote_version_id
          where ap.org_id = q.org_id and av.quote_id = q.id
       ) a on true
      where q.org_id = $1
        and (j.id is not null
             or q.status in ('sent', 'approved', 'declined', 'expired', 'cancelled'))
        and ((j.id is null and q.status = 'sent') or $2::int is null
             or f.first_sent >= now() - make_interval(days => $2::int))
      order by f.first_sent, q.id`,
    [shopId, periodDays],
  );
  return r.rows.map((q) => ({
    status: q.status,
    kindId: q.kind_id,
    kindName: q.kind_name,
    priceCents: q.price_cents,
    firstSentAtMs: Number(q.first_sent_ms),
    approvedAtMs: q.approved_ms === null ? null : Number(q.approved_ms),
    lostReason: q.lost_reason,
    customerSource: q.customer_source,
  }));
}
