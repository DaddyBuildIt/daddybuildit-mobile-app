"use client";

import { Button, EmptyState } from "@/ui";

export default function ErrorPage({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main id="main" tabIndex={-1} className="page">
      <EmptyState title="Something went wrong" action={<Button onClick={reset}>Try again</Button>}>
        Nothing you typed was lost on our side. Try again in a moment.
      </EmptyState>
    </main>
  );
}
