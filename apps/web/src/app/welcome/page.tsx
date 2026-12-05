import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/ui";
import { safeNext } from "@/lib/safe-next";
import { timeZoneLabel, timeZones } from "@/lib/time-zones";
import { requireUser, resolveShop } from "@/server/context";
import { WelcomeForm } from "./WelcomeForm";

export const metadata: Metadata = { title: "Set up your shop" };

/** First-time setup, for a signed-in person with no shop yet. */
export default async function WelcomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireUser();
  const next = safeNext((await searchParams).next) ?? "/app";
  if (await resolveShop(session)) redirect(next);
  const zones = timeZones().map((z) => ({ value: z, label: timeZoneLabel(z) }));
  return (
    <main id="main" tabIndex={-1} className="page">
      <PageHeader title="Set up your shop" subtitle="Three quick things, then you are in." />
      <WelcomeForm zones={zones} next={next} defaultName={session.user.name ?? ""} />
    </main>
  );
}
