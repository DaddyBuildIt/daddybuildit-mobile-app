import { formatCents } from "@benchbook/engine";
import type { Metadata } from "next";
import { Card, EmptyState, LinkList, PageHeader, StatusChip, type LinkListItem } from "@/ui";
import { JOB_STATUS_LABEL, type JobListItem } from "@/lib/jobs";
import { formatMinutes } from "@/lib/quotes";
import { requireShop } from "@/server/context";
import { listJobs, listReadyQuotes } from "@/server/jobs/store";
import { ReadyToStart } from "./ReadyToStart";

export const metadata: Metadata = { title: "Jobs" };

function items(jobs: JobListItem[]): LinkListItem[] {
  return jobs.map((j) => ({
    id: j.id,
    href: `/app/jobs/${j.id}`,
    label: j.title,
    detail: j.customerName ?? "No customer",
    aside: (
      <>
        <StatusChip
          tone={j.status === "in_progress" ? "info" : j.status === "cancelled" ? "neutral" : "good"}
        >
          {j.status === "open" ? "No time logged yet" : JOB_STATUS_LABEL[j.status]}
        </StatusChip>
        <span>{formatCents(j.priceCents)}</span>
        <span>{formatMinutes(j.loggedMinutes)} logged</span>
      </>
    ),
  }));
}

export default async function JobsPage() {
  // Each page checks for itself: a layout does not run again on every move between tabs.
  const { shop, run } = await requireShop();
  const { jobs, ready } = await run(async (tx) => ({
    jobs: await listJobs(tx, shop.id),
    ready: await listReadyQuotes(tx, shop.id),
  }));
  const working = [...jobs.inProgress, ...jobs.readyToWork];
  const nothing =
    working.length +
      ready.length +
      jobs.done.length +
      jobs.closed.length +
      jobs.cancelled.length ===
    0;

  return (
    <>
      <PageHeader title="Jobs" subtitle="Work you said yes to." />
      {nothing ? (
        <EmptyState title="No jobs yet">
          A job is work your customer said yes to. When a customer approves a quote, it shows up
          here, ready to start. Then you track your time and costs, and see what it really paid.
        </EmptyState>
      ) : null}
      {working.length > 0 ? (
        <Card title="In progress">
          <LinkList label="In progress" items={items(working)} />
        </Card>
      ) : null}
      {ready.length > 0 ? (
        <Card title="Ready to start">
          <ReadyToStart label="Ready to start" quotes={ready} />
        </Card>
      ) : null}
      {jobs.done.length > 0 ? (
        <Card title="Work done, not closed out">
          <LinkList label="Work done, not closed out" items={items(jobs.done)} />
        </Card>
      ) : null}
      {jobs.closed.length > 0 ? (
        <Card>
          <details className="bb-folded">
            <summary>Closed ({jobs.closed.length})</summary>
            <LinkList label="Closed" items={items(jobs.closed)} />
          </details>
        </Card>
      ) : null}
      {jobs.cancelled.length > 0 ? (
        <Card>
          <details className="bb-folded">
            <summary>Cancelled ({jobs.cancelled.length})</summary>
            <LinkList label="Cancelled" items={items(jobs.cancelled)} />
          </details>
        </Card>
      ) : null}
    </>
  );
}
