import type { Metadata } from "next";
import { Card, PageHeader, Rows } from "@/ui";
import { requireShop } from "@/server/context";
import { SignOutButton } from "./SignOutButton";

export const metadata: Metadata = { title: "More" };

export default async function MorePage() {
  const { user, shop } = await requireShop();
  return (
    <>
      <PageHeader title="More" subtitle="Your shop and your settings." />
      <Card title="You">
        <Rows
          rows={[
            { label: "Signed in as", value: user.email },
            { label: "Shop", value: shop.name },
          ]}
        />
      </Card>
      <SignOutButton />
    </>
  );
}
