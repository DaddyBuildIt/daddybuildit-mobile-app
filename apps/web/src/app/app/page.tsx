import type { Metadata } from "next";
import { EmptyState, PageHeader } from "@/ui";
import { requireShop } from "@/server/context";

export const metadata: Metadata = { title: "Today" };

export default async function TodayPage() {
  // Each page checks for itself: a layout does not run again on every move between tabs.
  await requireShop();
  return (
    <>
      <PageHeader title="Today" subtitle="What needs you right now." />
      <EmptyState title="Nothing here yet">
        This is where you will see the quotes waiting on an answer and the jobs you are working on.
      </EmptyState>
    </>
  );
}
