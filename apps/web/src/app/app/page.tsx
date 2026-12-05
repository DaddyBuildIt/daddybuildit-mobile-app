import { formatCents } from "@benchbook/engine";
import type { Metadata } from "next";
import { BigNumber, ButtonLink, Card, Checklist, PageHeader } from "@/ui";
import { requireShop } from "@/server/context";

export const metadata: Metadata = { title: "Today" };

export default async function TodayPage() {
  // Each page checks for itself: a layout does not run again on every move between tabs.
  const { shop, run } = await requireShop();
  const { rateCents, kinds } = await run(async (tx) => {
    const rate = await tx.query<{ rate_cents: number }>(
      "select rate_cents from app.rate_settings where org_id = $1 and is_current limit 1",
      [shop.id],
    );
    const live = await tx.query<{ n: number }>(
      "select count(*)::int as n from app.job_types where org_id = $1 and archived_at is null",
      [shop.id],
    );
    return { rateCents: rate.rows[0]?.rate_cents ?? null, kinds: live.rows[0]!.n };
  });
  const ready = rateCents !== null && kinds > 0;

  return (
    <>
      <PageHeader title="Today" subtitle="What needs you right now." />
      {ready ? (
        <>
          <Card dark title="Your shop rate">
            <BigNumber label="An hour of your shop" value={formatCents(rateCents)} note="an hour" />
          </Card>
          <ButtonLink block href="/app/quotes">
            Make your first quote
          </ButtonLink>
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
