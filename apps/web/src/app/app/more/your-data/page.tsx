import type { Metadata } from "next";
import { ButtonLink, Card, PageHeader } from "@/ui";
import { requireShop } from "@/server/context";
import { ExportPanel } from "./ExportPanel";

export const metadata: Metadata = { title: "Your data" };

export default async function YourDataPage() {
  const { shop, run } = await requireShop();
  const last = await run(async (tx) => {
    const r = await tx.query<{ requested_at: Date }>(
      `select requested_at from app.exports
        where org_id = $1 and status = 'ready' order by requested_at desc limit 1`,
      [shop.id],
    );
    return r.rows[0]?.requested_at ?? null;
  });
  return (
    <>
      <PageHeader
        title="Your data"
        subtitle="It is yours. Take a copy any time, or delete it all."
        backHref="/app/more"
        backLabel="More"
      />
      <Card title="Export everything">
        <div className="stack">
          <p>
            Save one file with everything your shop has entered: customers, quotes, jobs, time,
            costs and more. Money is in whole cents. Anyone in your shop can do this.
          </p>
          <ExportPanel lastExportedAt={last ? last.toISOString() : null} timeZone={shop.timeZone} />
        </div>
      </Card>
      <Card title="Delete my shop and account">
        <div className="stack">
          <p>This removes your shop and everything in it for good. We will ask you to confirm.</p>
          <ButtonLink variant="secondary" block href="/app/more/your-data/delete">
            Delete my shop and account
          </ButtonLink>
        </div>
      </Card>
    </>
  );
}
