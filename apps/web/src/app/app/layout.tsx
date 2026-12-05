import type { ReactNode } from "react";
import { BottomTabs, type TabItem } from "@/ui";
import { requireShop } from "@/server/context";
import { RememberJobs } from "./RememberJobs";
import { JobsIcon, MoreIcon, QuotesIcon, TodayIcon } from "./tab-icons";

const TABS: TabItem[] = [
  { href: "/app", label: "Today", icon: <TodayIcon />, exact: true },
  { href: "/app/quotes", label: "Quotes", icon: <QuotesIcon /> },
  { href: "/app/jobs", label: "Jobs", icon: <JobsIcon /> },
  { href: "/app/more", label: "More", icon: <MoreIcon /> },
];

/**
 * The signed-in area. Every screen under /app gets the bottom tab bar, and
 * needs a session with a shop: no session goes to /sign-in (coming back here
 * afterwards), no shop yet goes to /welcome.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const { user, shop } = await requireShop();
  return (
    <div className="app-shell">
      <RememberJobs userId={user.id} shopId={shop.id} email={user.email} />
      <main id="main" tabIndex={-1} className="page">
        {children}
      </main>
      <BottomTabs items={TABS} />
    </div>
  );
}
