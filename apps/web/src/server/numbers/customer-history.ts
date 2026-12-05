import "server-only";
import type { Db } from "@benchbook/db";
import {
  computeCustomerHistory,
  type CustomerHistoryResult,
  type CustomerJob,
  type CustomerQuote,
  type QuoteState,
} from "@benchbook/engine";
import { readSnapshot } from "@/lib/closeout";
import { notDropped } from "@/server/quotes/live";
import { getShopRate } from "@/server/shop-rate";
import { quoteOutcomeSql } from "./quotes";

/**
 * One customer's history: their sent quotes (drafts are not shown, the customer
 * never saw them) and their closed jobs, read from the frozen close-outs so the
 * figures match the numbers screen. The engine does the counting and the sums.
 * The caller has already checked the customer is in this shop.
 *
 * How each quote ended is `quoteOutcomeSql` (./quotes.ts), the numbers
 * screen's own rule: a quote that has a job is won, at the price of the
 * version the job is on, while a change to the job is being written or waits
 * for the customer, and cancelled when the job was cancelled.
 */
export async function customerHistory(
  tx: Db,
  shop: { id: string; timeZone: string },
  customerId: string,
): Promise<CustomerHistoryResult> {
  const quotes = await tx.query<{
    id: string;
    title: string;
    status: QuoteState;
    price_cents: number;
    first_sent_ms: string;
  }>(
    `select q.id, q.title, ${quoteOutcomeSql("q", "j")} as status,
            v.price_cents,
            (extract(epoch from f.first_sent) * 1000)::bigint::text as first_sent_ms
       from app.quotes q
       left join app.jobs j on j.org_id = q.org_id and j.quote_id = q.id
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
      where q.org_id = $1 and q.customer_id = $2
        and (j.id is not null
             or q.status in ('sent', 'approved', 'declined', 'expired', 'cancelled'))
      order by f.first_sent desc, q.id`,
    [shop.id, customerId],
  );
  const closed = await tx.query<{
    job_id: string;
    title: string;
    snapshot: unknown;
    closed_ms: string;
    month: string;
  }>(
    `select j.id as job_id, q.title, c.snapshot,
            (extract(epoch from c.closed_at) * 1000)::bigint::text as closed_ms,
            to_char(c.closed_at at time zone $3, 'YYYY-MM') as month
       from app.closeouts c
       join app.jobs j on j.org_id = c.org_id and j.id = c.job_id
       join app.quotes q on q.org_id = j.org_id and q.id = j.quote_id
      where c.org_id = $1 and q.customer_id = $2 and j.status = 'closed'
      order by c.closed_at desc, c.id`,
    [shop.id, customerId, shop.timeZone],
  );
  const jobs: CustomerJob[] = [];
  for (const row of closed.rows) {
    const s = readSnapshot(row.snapshot);
    // A close-out written in some other form cannot be read, so it is left out, as on the numbers screen.
    if (!s) continue;
    const quoted: Record<string, number> = {};
    const actual: Record<string, number> = {};
    for (const stage of s.closeout.stages) {
      quoted[stage.stage] = stage.quotedMinutes;
      actual[stage.stage] = stage.actualMinutes;
    }
    jobs.push({
      id: row.job_id,
      title: row.title,
      closedAtMs: Number(row.closed_ms),
      figures: {
        priceCents: s.priceCents,
        quotedMinutesByStage: quoted,
        actualMinutesByStage: actual,
        quotedMaterialsCents: s.quotedMaterialsCents,
        quotedExtrasCents: s.quotedExtrasCents,
        actualMaterialsCents: s.actualMaterialsCents,
        actualExtrasCents: s.actualExtrasCents,
        kindId: s.kind?.id ?? null,
        kindName: s.kind?.name ?? null,
        month: row.month,
      },
    });
  }
  const quoteRows: CustomerQuote[] = quotes.rows.map((q) => ({
    id: q.id,
    title: q.title,
    status: q.status,
    priceCents: q.price_cents,
    sentAtMs: Number(q.first_sent_ms),
  }));
  const rate = await getShopRate(tx, shop.id);
  return computeCustomerHistory({
    quotes: quoteRows,
    jobs,
    shopRateCents: rate?.rateCents ?? null,
  });
}
