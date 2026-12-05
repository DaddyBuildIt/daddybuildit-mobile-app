import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/ui";
import { JOB_STATUS_LABEL } from "@/lib/jobs";
import { requireShop } from "@/server/context";
import { getJobDetail } from "@/server/jobs/store";
import { JobScreen } from "./JobScreen";

export const metadata: Metadata = { title: "Job" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Each page checks for itself: a layout does not run again on every move between tabs.
  const { shop, user, run } = await requireShop();
  if (!UUID.test(id)) notFound();
  const job = await run((tx) => getJobDetail(tx, shop.id, id));
  // Another shop's job is the same plain 404 as one that is not there.
  if (!job) notFound();
  return (
    <>
      <PageHeader
        title={job.title}
        subtitle={`${job.customerName ?? "No customer"}. ${JOB_STATUS_LABEL[job.status]}.`}
        backHref="/app/jobs"
        backLabel="Jobs"
      />
      <JobScreen initial={job} userId={user.id} shopId={shop.id} timeZone={shop.timeZone} />
    </>
  );
}
