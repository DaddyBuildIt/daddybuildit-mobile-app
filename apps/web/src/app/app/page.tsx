import { formatCents } from "@benchbook/engine";
import type { Metadata } from "next";
import { BigNumber, ButtonLink, Card, Checklist, LinkList, PageHeader, StatusChip } from "@/ui";
import { formatDay } from "@/lib/format-time";
import { formatMinutes } from "@/lib/quotes";
import { requireShop } from "@/server/context";
import { listInProgress, listReadyQuotes } from "@/server/jobs/store";
import { ReadyToStart } from "./jobs/ReadyToStart";
import { TodayTimer } from "./TodayTimer";

export const metadata: Metadata = { title: "Today" };

interface Waiting {
  id: string;
  title: string;
  customer_name: string | null;
  price_cents: number;
  sent_at: Date | null;
  live_links: number;
}

export default async function TodayPage() {
  // Each page checks for itself: a layout does not run again on every move between tabs.
  const { shop, user, run } = await requireShop();
  const { rateCents, kinds, waiting, ready, working } = await run(async (tx) => {
    const rate = await tx.query<{ rate_cents: number }>(
      "select rate_cents from app.rate_settings where org_id = $1 and is_current limit 1",
      [shop.id],
    );
    const live = await tx.query<{ n: number }>(
      "select count(*)::int as n from app.job_types where org_id = $1 and archived_at is null",
      [shop.id],
    );
    // Sent quotes waiting on the customer, oldest first (they have waited longest).
    const waiting = await tx.query<Waiting>(
      `select q.id, q.title, c.name as customer_name, v.price_cents, v.sent_at,
              (select count(*)::int from app.share_links l
                where l.org_id = q.org_id and l.quote_version_id = v.id
                  and l.revoked_at is null and l.expires_at > now()) as live_links
         from app.quotes q
         left join app.customers c on c.org_id = q.org_id and c.id = q.customer_id
         join lateral (
           select id, price_cents, sent_at from app.quote_versions
            where org_id = q.org_id and quote_id = q.id order by version_no desc limit 1
         ) v on true
        where q.org_id = $1 and q.status = 'sent'
        order by v.sent_at asc nulls last, q.id
        limit 20`,
      [shop.id],
    );
    return {
      rateCents: rate.rows[0]?.rate_cents ?? null,
      kinds: live.rows[0]!.n,
      waiting: waiting.rows,
      // Approved quotes with no job yet, and the jobs being worked on.
      ready: await listReadyQuotes(tx, shop.id),
      working: await listInProgress(tx, shop.id),
    };
  });
  const setUp = rateCents !== null && kinds > 0;
  const hasQuotes = waiting.length > 0 || ready.length > 0 || working.length > 0;

  return (
    <>
      <TodayTimer
        userId={user.id}
        shopId={shop.id}
        titles={Object.fromEntries(working.map((j) => [j.id, j.title]))}
      />
      <PageHeader title="Today" subtitle="What needs you right now." />
      {ready.length > 0 ? (
        <Card title="Approved, ready to start">
          <ReadyToStart label="Approved, ready to start" quotes={ready} />
        </Card>
      ) : null}
      {working.length > 0 ? (
        <Card title="In progress">
          <LinkList
            label="In progress"
            items={working.map((j) => ({
              id: j.id,
              href: `/app/jobs/${j.id}`,
              label: j.title,
              detail: j.customerName ?? "No customer",
              aside: (
                <>
                  <StatusChip tone="info">
                    {j.status === "open" ? "No time logged yet" : "In progress"}
                  </StatusChip>
                  <span>{formatMinutes(j.loggedMinutes)} logged</span>
                </>
              ),
            }))}
          />
        </Card>
      ) : null}
      {waiting.length > 0 ? (
        <Card title="Waiting on a customer">
          <LinkList
            label="Waiting on a customer"
            items={waiting.map((q) => ({
              id: q.id,
              href: `/app/quotes/${q.id}`,
              label: q.title,
              detail: `${q.customer_name ?? "No customer"}${
                q.sent_at ? `, sent ${formatDay(q.sent_at.toISOString(), shop.timeZone)}` : ""
              }`,
              aside: (
                <>
                  <StatusChip tone={q.live_links > 0 ? "info" : "warn"}>
                    {q.live_links > 0 ? "Sent" : "No working link"}
                  </StatusChip>
                  <span>{formatCents(q.price_cents)}</span>
                </>
              ),
            }))}
          />
        </Card>
      ) : null}
      {setUp ? (
        <>
          <Card dark title="Your shop rate">
            <BigNumber label="An hour of your shop" value={formatCents(rateCents)} note="an hour" />
          </Card>
          <ButtonLink block href="/app/quotes">
            {hasQuotes ? "Your quotes" : "Make your first quote"}
          </ButtonLink>
          <Card title="Your numbers">
            <div className="stack">
              <p>What an hour really pays, how your quotes end and what is booked.</p>
              <ButtonLink variant="secondary" block href="/app/more/numbers">
                See your numbers
              </ButtonLink>
            </div>
          </Card>
        </>
      ) : (
        <Card title="Get set up">
          <div className="stack">
            <p>Two quick steps, then you can make your first quote.</p>
            <Checklist
              items={[
                {
                  label: "Set your shop rate",
                  href: "/app/more/shop-rate",
                  done: rateCents !== null,
                  help: "What an hour of your shop has to earn.",
                },
                {
                  label: "Add a kind of job",
                  href: "/app/more/kinds",
                  done: kinds > 0,
                  help: "Like a dining table or a bookshelf, with its steps.",
                },
              ]}
            />
          </div>
        </Card>
      )}
    </>
  );
}
