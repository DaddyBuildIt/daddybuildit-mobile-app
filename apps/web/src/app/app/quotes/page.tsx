import type { Metadata } from "next";
import { EmptyState, PageHeader } from "@/ui";

export const metadata: Metadata = { title: "Quotes" };

export default function QuotesPage() {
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
