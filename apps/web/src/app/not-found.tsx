import { ButtonLink, EmptyState } from "@/ui";

export default function NotFound() {
  return (
    <main id="main" tabIndex={-1} className="page">
      <EmptyState
        title="We could not find that page"
        action={<ButtonLink href="/">Go home</ButtonLink>}
      >
        The address may be wrong, or the page may have moved.
      </EmptyState>
    </main>
  );
}
