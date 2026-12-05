import type { Metadata } from "next";
import { Card, Notice, PageHeader } from "@/ui";
import { requireShop } from "@/server/context";
import { ExportPanel } from "../ExportPanel";
import { DeleteForm } from "./DeleteForm";

export const metadata: Metadata = { title: "Delete your shop" };

export default async function DeleteShopPage() {
  const { shop, role, run } = await requireShop();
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
        title="Delete your shop"
        subtitle="This cannot be undone."
        backHref="/app/more/your-data"
        backLabel="Your data"
      />
      {role !== "owner" ? (
        <Notice tone="warning" title="Only the owner can do this">
          Ask the owner of the shop to delete it. You can still export everything.
        </Notice>
      ) : null}
      <Card title="What will be deleted">
        <div className="stack">
          <p>Everything in {shop.name}, for good:</p>
          <ul className="bb-bullets">
            <li>your shop rate, kinds of job and customers</li>
            <li>every quote, including the ones you sent, and the links your customers use</li>
            <li>every job, with its time, costs and close-out</li>
            <li>your files and your activity log</li>
            <li>you and anyone else who belongs only to this shop: sign-in and email address</li>
          </ul>
          <p>
            We cannot get any of it back, and neither can you. If you sign in again with the same
            email, you start from nothing.
          </p>
        </div>
      </Card>
      <Card title="First, save a copy">
        <div className="stack">
          <p>Export everything now, so you keep your own records.</p>
          <ExportPanel lastExportedAt={last ? last.toISOString() : null} timeZone={shop.timeZone} />
        </div>
      </Card>
      {role === "owner" ? (
        <Card title="Then confirm">
          <DeleteForm shopName={shop.name} />
        </Card>
      ) : null}
    </>
  );
}
