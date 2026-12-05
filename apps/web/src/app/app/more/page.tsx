import type { Metadata } from "next";
import { ButtonLink, Card, PageHeader, Rows } from "@/ui";
import { NoSignalCard } from "@/lib/offline/NoSignalCard";
import { requireShop } from "@/server/context";
import { SignOutButton } from "./SignOutButton";

export const metadata: Metadata = { title: "More" };

export default async function MorePage() {
  const { user, shop } = await requireShop();
  return (
    <>
      <PageHeader title="More" subtitle="Your shop and your settings." />
      <Card title="Set up your shop">
        <div className="stack">
          <ButtonLink variant="secondary" block href="/app/more/plan">
            Plan
          </ButtonLink>
          <ButtonLink variant="secondary" block href="/app/more/shop-rate">
            Shop rate
          </ButtonLink>
          <ButtonLink variant="secondary" block href="/app/more/kinds">
            Kinds of job
          </ButtonLink>
          <ButtonLink variant="secondary" block href="/app/more/lessons">
            What your jobs taught you
          </ButtonLink>
          <ButtonLink variant="secondary" block href="/app/more/customers">
            Customers
          </ButtonLink>
          <ButtonLink variant="secondary" block href="/app/more/sending">
            Sending quotes
          </ButtonLink>
        </div>
      </Card>
      <Card title="How your shop is doing">
        <div className="stack">
          <ButtonLink variant="secondary" block href="/app/more/numbers">
            Your numbers
          </ButtonLink>
        </div>
      </Card>
      <Card title="Your data">
        <div className="stack">
          <ButtonLink variant="secondary" block href="/app/more/your-data">
            Export or delete your data
          </ButtonLink>
          <ButtonLink variant="secondary" block href="/app/more/activity">
            Activity
          </ButtonLink>
        </div>
      </Card>
      <NoSignalCard />
      <Card title="You">
        <Rows
          rows={[
            { label: "Signed in as", value: user.email },
            { label: "Shop", value: shop.name },
          ]}
        />
      </Card>
      <SignOutButton userId={user.id} shopId={shop.id} />
    </>
  );
}
