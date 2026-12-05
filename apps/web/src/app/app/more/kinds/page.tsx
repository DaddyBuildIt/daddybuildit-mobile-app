import type { Metadata } from "next";
import { PageHeader } from "@/ui";
import { requireShop } from "@/server/context";
import { listJobTypes } from "@/server/job-types";
import { KindsManager } from "./KindsManager";

export const metadata: Metadata = { title: "Kinds of job" };

export default async function KindsPage() {
  const { shop, run } = await requireShop();
  const kinds = await run((tx) => listJobTypes(tx, shop.id, true));
  return (
    <>
      <PageHeader
        title="Kinds of job"
        subtitle="The kinds of work you quote, and the steps each one goes through."
        backHref="/app/more"
        backLabel="More"
      />
      <KindsManager initial={kinds} />
    </>
  );
}
