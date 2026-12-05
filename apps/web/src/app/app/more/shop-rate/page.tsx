import type { Metadata } from "next";
import { PageHeader } from "@/ui";
import { formatSavedAt } from "@/lib/format-time";
import { requireShop } from "@/server/context";
import { getShopRate } from "@/server/shop-rate";
import { ShopRateForm } from "./ShopRateForm";

export const metadata: Metadata = { title: "Shop rate" };

export default async function ShopRatePage() {
  const { shop, run } = await requireShop();
  const saved = await run((tx) => getShopRate(tx, shop.id));
  return (
    <>
      <PageHeader
        title="Shop rate"
        subtitle="What an hour of your shop has to earn."
        backHref="/app/more"
        backLabel="More"
      />
      <ShopRateForm
        saved={saved}
        savedLabel={saved ? formatSavedAt(saved.savedAt, shop.timeZone) : null}
        timeZone={shop.timeZone}
      />
    </>
  );
}
