import type { Metadata } from "next";
import { PageHeader } from "@/ui";
import { requireShop } from "@/server/context";
import { QuoteSettingsForm } from "./QuoteSettingsForm";

export const metadata: Metadata = { title: "Sending quotes" };

export default async function SendingPage() {
  const { shop, role, run } = await requireShop();
  const settings = await run(async (tx) => {
    const r = await tx.query<{ payment_link: string | null; quote_valid_days: number }>(
      "select payment_link, quote_valid_days from app.organizations where id = $1",
      [shop.id],
    );
    return r.rows[0]!;
  });
  return (
    <>
      <PageHeader
        title="Sending quotes"
        subtitle="Your payment link and how long a quote link works."
        backHref="/app/more"
        backLabel="More"
      />
      <QuoteSettingsForm
        initial={{ paymentLink: settings.payment_link, quoteValidDays: settings.quote_valid_days }}
        canEdit={role === "owner"}
      />
    </>
  );
}
