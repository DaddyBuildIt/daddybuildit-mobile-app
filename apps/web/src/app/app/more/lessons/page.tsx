import type { Metadata } from "next";
import { PageHeader } from "@/ui";
import { requireShop } from "@/server/context";
import { allLessons } from "@/server/suggestions";
import { LessonsManager } from "./LessonsManager";

export const metadata: Metadata = { title: "What your jobs taught you" };

export default async function LessonsPage() {
  // Each page checks for itself: a layout does not run again on every move between tabs.
  const { shop, run } = await requireShop();
  const kinds = await run((tx) => allLessons(tx, shop.id));
  return (
    <>
      <PageHeader
        title="What your jobs taught you"
        subtitle="Numbers from your closed jobs, for the next quote."
        backHref="/app/more"
        backLabel="More"
      />
      <LessonsManager initial={kinds} />
    </>
  );
}
