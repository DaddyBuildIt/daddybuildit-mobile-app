import type { Metadata } from "next";
import { EmptyState, PageHeader } from "@/ui";

export const metadata: Metadata = { title: "More" };

export default function MorePage() {
  return (
    <>
      <PageHeader title="More" subtitle="Your shop and your settings." />
      <EmptyState title="Nothing here yet">
        This is where you will set your shop rate, your prices and how you sign in.
      </EmptyState>
    </>
  );
}
