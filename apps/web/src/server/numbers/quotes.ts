import "server-only";
import type { Db } from "@benchbook/db";
import type { QuoteFigures, QuoteState } from "@benchbook/engine";

/**
 * The shop's quotes that were sent, as the engine reads them: status, kind of
 * work, the price of the newest sent version, when it was first sent and when
 * the customer said yes.
 *
 * A quote that is still waiting is always listed. The others are listed when
 * they were first sent inside the period.
 *
 * "When the customer said yes" is the customer's own approval time. A quote the
 * maker marked approved by hand has no approval row, so the time of that change
 * (the quote's last update, which an approved quote cannot move past) stands in.
 */
export async function readQuotes(
  tx: Db,
  shopId: string,
  periodDays: number | null,
): Promise<QuoteFigures[]> {
  const r = await tx.query<{
    status: QuoteState;
    kind_id: string | null;
    kind_name: string | null;
    price_cents: number;
    first_sent_ms: string;
    approved_ms: string | null;
  }>(
    `select q.status, q.job_type_id as kind_id, t.name as kind_name, v.price_cents,
            (extract(epoch from f.first_sent) * 1000)::bigint::text as first_sent_ms,
            case when q.status = 'approved'
                 then (extract(epoch from coalesce(a.approved_at, q.updated_at)) * 1000)::bigint::text
            end as approved_ms
       from app.quotes q
       left join app.job_types t on t.org_id = q.org_id and t.id = q.job_type_id
       join lateral (
         select price_cents from app.quote_versions
          where org_id = q.org_id and quote_id = q.id and sent_at is not null
          order by version_no desc limit 1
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
        and q.status in ('sent', 'approved', 'declined', 'expired', 'cancelled')
        and (q.status = 'sent' or $2::int is null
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
  }));
}
