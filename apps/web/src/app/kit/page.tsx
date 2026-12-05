import type { Metadata } from "next";
import { KitDemo } from "./KitDemo";

export const metadata: Metadata = {
  title: "UI kit",
  robots: { index: false, follow: false },
};

export default function KitPage() {
  return <KitDemo />;
}
