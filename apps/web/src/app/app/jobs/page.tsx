import type { Metadata } from "next";
import { EmptyState, PageHeader } from "@/ui";

export const metadata: Metadata = { title: "Jobs" };

export default function JobsPage() {
  return (
    <>
      <PageHeader title="Jobs" subtitle="Work you said yes to." />
      <EmptyState title="No jobs yet">
        When a customer says yes, the job shows up here. You will track your time and costs, and see
        what it really paid.
      </EmptyState>
    </>
  );
}
