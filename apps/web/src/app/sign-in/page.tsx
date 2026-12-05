import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/ui";
import { safeNext } from "@/lib/safe-next";
import { getSession } from "@/server/context";
import { ForgetOnArrival } from "../ForgetOnArrival";
import { SignInForm } from "./SignInForm";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const next = safeNext((await searchParams).next) ?? "/app";
  // Already signed in: carry on to where they were headed.
  if (await getSession()) redirect(next);
  return (
    <main id="main" tabIndex={-1} className="page">
      <PageHeader
        title="Sign in"
        subtitle="We email you a code. No password to remember."
        backHref="/"
        backLabel="Home"
      />
      <ForgetOnArrival />
      <SignInForm next={next} />
    </main>
  );
}
