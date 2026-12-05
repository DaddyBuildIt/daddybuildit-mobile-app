import type { Metadata } from "next";
import { headers } from "next/headers";
import { isGatedAction } from "@/lib/plan";
import { requireShop } from "@/server/context";
import { getPlan, planSettings } from "@/server/plan";
import { PlanView } from "./PlanView";

export const metadata: Metadata = { title: "Plan" };

export default async function PlanPage({
  searchParams,
}: {
  searchParams: Promise<{ refused?: string | string[] }>;
}) {
  const { shop, run } = await requireShop();
  const settings = planSettings(undefined, (await headers()).get("cookie"));
  const plan = await run((tx) => getPlan(tx, shop.id, settings));
  const asked = (await searchParams).refused;
  const refused = isGatedAction(asked) ? asked : undefined;
  return <PlanView plan={plan} refused={refused} />;
}
