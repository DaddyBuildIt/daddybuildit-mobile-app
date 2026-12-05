import type { Metadata } from "next";
import { EmptyState, PageHeader } from "@/ui";
import { requireShop } from "@/server/context";

export const metadata: Metadata = { title: "Quotes" };

export default async function QuotesPage() {
  // Each page checks for itself: a layout does not run again on every move between tabs.
  await requireShop();
  return (
    <>
      <PageHeader title="Quotes" subtitle="Prices you have given or are working on." />
      <EmptyState title="No quotes yet">
        Your quotes will be listed here. You will start one, see what the job has to cost, and send
        it.
      </EmptyState>
    </>
  );
}
