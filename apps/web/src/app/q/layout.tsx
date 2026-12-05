import type { Metadata } from "next";
import type { ReactNode } from "react";

/**
 * The customer's quote page. One title for every case (a working link, and
 * every link that is not), so the browser tab says nothing about which it is.
 * Never indexed, never followed, no Referer sent from it.
 */
export const metadata: Metadata = {
  title: "Your quote",
  referrer: "no-referrer",
  robots: { index: false, follow: false, nocache: true },
};

export default function CustomerLayout({ children }: { children: ReactNode }) {
  return (
    <main id="main" tabIndex={-1} className="page">
      {children}
    </main>
  );
}
