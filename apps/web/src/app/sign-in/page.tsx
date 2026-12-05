import type { Metadata } from "next";
import { ButtonLink, Notice, PageHeader } from "@/ui";

export const metadata: Metadata = { title: "Sign in" };

export default function SignInPage() {
  return (
    <main id="main" tabIndex={-1} className="page">
      <PageHeader title="Sign in" backHref="/" backLabel="Home" />
      <Notice tone="info" title="Sign in is not ready yet.">
        Soon you will type your email and we will send you a code. No password to remember.
      </Notice>
      <ButtonLink href="/app" variant="secondary" block>
        Look around the app
      </ButtonLink>
    </main>
  );
}
