import "server-only";
import type { CustomerCopy, CustomerLine } from "@/lib/quotes";

/**
 * The cleaned copy of a quote version for the customer: the ONE place it is
 * made. The preview screen uses it, and sending a quote (the next slice)
 * must use it too.
 *
 * It holds exactly five things: the shop's name, the title, the maker's own
 * "what you get" lines, one price and the deposit. A change to a job adds two:
 * the maker's reason for it and the total before it. It is built only from
 * these arguments, so no cost, hours, margin or materials can reach it. If
 * the maker wrote no lines, the copy has one line: the title.
 */
export function customerCopy(parts: {
  shopName: string;
  title: string;
  customerLines: readonly CustomerLine[];
  priceCents: number;
  /** 0 when there is no deposit. */
  depositCents: number;
  /** For a change to a job: the maker's reason and the total before the change. */
  change?: { reason: string; earlierTotalCents: number } | null;
}): CustomerCopy {
  const lines: CustomerLine[] =
    parts.customerLines.length > 0
      ? parts.customerLines.map((l) => ({
          description: l.description,
          quantity: l.quantity ?? null,
          unit: l.unit ?? null,
        }))
      : [{ description: parts.title, quantity: null, unit: null }];
  return {
    shopName: parts.shopName,
    title: parts.title,
    lines,
    totalCents: parts.priceCents,
    depositCents: parts.depositCents,
    ...(parts.change
      ? {
          change: {
            reason: parts.change.reason,
            earlierTotalCents: parts.change.earlierTotalCents,
          },
        }
      : {}),
  };
}
