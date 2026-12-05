import type { Metadata } from "next";
import { PageHeader } from "@/ui";
import { readPeriod } from "@/lib/numbers";
import { requireShop } from "@/server/context";
import { shopNumbers } from "@/server/numbers";
import { HourPaidSection, StagesSection } from "./HoursSections";
import { LostSection, OverSection, SourcesSection } from "./FactsSections";
import { BookedSection, QuotesSection, RateCheckSection } from "./OtherSections";
import { PeriodSwitch } from "./Parts";

export const metadata: Metadata = { title: "Your numbers" };

export default async function NumbersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Each page checks for itself: a layout does not run again on every move between tabs.
  const { shop, run } = await requireShop();
  const asked = (await searchParams).period;
  const period = readPeriod(typeof asked === "string" ? asked : null);
  const n = await run((tx) => shopNumbers(tx, shop, period));
  return (
    <>
      <PageHeader
        title="Your numbers"
        subtitle="What your own jobs and quotes say."
        backHref="/app/more"
        backLabel="More"
      />
      <PeriodSwitch period={period} />
      <HourPaidSection data={n.closedJobs} shopRateCents={n.shopRateCents} period={period} />
      <StagesSection data={n.closedJobs} />
      <QuotesSection data={n.quotes} period={period} followUps={n.followUps} />
      <LostSection data={n.lostReasons} period={period} />
      <OverSection data={n.overReasons} period={period} />
      <SourcesSection data={n.sources} period={period} />
      <BookedSection data={n.workBooked} weeks={n.weeks.pace} />
      <RateCheckSection data={n.shopRateCheck} />
    </>
  );
}
