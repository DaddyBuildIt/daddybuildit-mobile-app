"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

export type TabItem = {
  href: string;
  label: string;
  icon: ReactNode;
  /** Mark current only on this exact address (for the first tab, which is a prefix of the others). */
  exact?: boolean;
};

export type BottomTabsProps = {
  items: TabItem[];
  /** Name of the navigation area, read out by screen readers. */
  label?: string;
};

/** The tab bar fixed to the bottom of the signed-in screens. The current tab is marked with aria-current. */
export function BottomTabs({ items, label = "Main" }: BottomTabsProps) {
  const pathname = usePathname();
  return (
    <nav className="bb-tabs" aria-label={label}>
      <ul>
        {items.map((item) => {
          const current = item.exact
            ? pathname === item.href
            : pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href}>
              <Link className="bb-tab" href={item.href} aria-current={current ? "page" : undefined}>
                {item.icon}
                <span>{item.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
