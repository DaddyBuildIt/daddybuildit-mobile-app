import type { Metadata } from "next";
import { ButtonLink, PageHeader } from "@/ui";
import { ForgetOnArrival } from "../ForgetOnArrival";

export const metadata: Metadata = { title: "Goodbye" };

/** Shown after a shop is deleted. Anyone may see it; it holds nothing. */
export default function GoodbyePage() {
  return (
    <main id="main" tabIndex={-1} className="page">
      <ForgetOnArrival />
      <PageHeader title="Your shop is deleted" subtitle="Thank you for trying Benchbook." />
      <div className="stack">
        <p>
          Your shop and everything in it are gone, and you are signed out. We kept no copy of your
          work. If you saved an export, that file is yours to keep.
        </p>
        <p>If you ever want to start again, you can sign in and set up a new shop.</p>
        <ButtonLink variant="secondary" block href="/">
          Go to the home page
        </ButtonLink>
      </div>
    </main>
  );
}
