import { EmptyState } from "@/ui";
import { INACTIVE_LINK } from "@/lib/sending";

/**
 * The one page for every link that does not work: unknown, ended, turned
 * off, replaced by a newer version, or not even shaped like a link. Nothing
 * on it tells those apart.
 */
export default function InactiveLink() {
  return <EmptyState title="This link is not active">{INACTIVE_LINK}</EmptyState>;
}
