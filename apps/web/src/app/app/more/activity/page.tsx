import type { Metadata } from "next";
import { PageHeader } from "@/ui";
import { requireShop } from "@/server/context";
import { ActivityQuery, listActivity } from "@/server/activity";
import { ActivityList } from "./ActivityList";

export const metadata: Metadata = { title: "Activity" };

export default async function ActivityPage() {
  const { shop, user, run } = await requireShop();
  const first = await run((tx) =>
    listActivity(tx, shop.id, user.id, ActivityQuery.parse({ limit: 20 })),
  );
  return (
    <>
      <PageHeader
        title="Activity"
        subtitle="Who changed what in your shop. You can read it, not change it."
        backHref="/app/more"
        backLabel="More"
      />
      <ActivityList initial={first} timeZone={shop.timeZone} />
    </>
  );
}
