import type { Metadata } from "next";
import { EmptyState, PageHeader } from "@/ui";

export const metadata: Metadata = { title: "Today" };

export default function TodayPage() {
  return (
    <>
      <PageHeader title="Today" subtitle="What needs you right now." />
      <EmptyState title="Nothing here yet">
        This is where you will see the quotes waiting on an answer and the jobs you are working on.
      </EmptyState>
    </>
  );
}
