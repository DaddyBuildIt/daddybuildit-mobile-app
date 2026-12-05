import type { ReactNode } from "react";
import { BottomTabs, type TabItem } from "@/ui";
import { JobsIcon, MoreIcon, QuotesIcon, TodayIcon } from "./tab-icons";

const TABS: TabItem[] = [
  { href: "/app", label: "Today", icon: <TodayIcon />, exact: true },
  { href: "/app/quotes", label: "Quotes", icon: <QuotesIcon /> },
  { href: "/app/jobs", label: "Jobs", icon: <JobsIcon /> },
  { href: "/app/more", label: "More", icon: <MoreIcon /> },
];

/** The signed-in area. Every screen under /app gets the bottom tab bar. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="app-shell">
      <main id="main" tabIndex={-1} className="page">
        {children}
      </main>
      <BottomTabs items={TABS} />
    </div>
  );
}
