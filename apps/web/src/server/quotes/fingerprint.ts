import "server-only";
import { canonicalJson, sha256Hex } from "@benchbook/db";
import { canonicalizeQuote, type QuoteInput } from "@benchbook/engine";
import type { CustomerLine } from "@/lib/quotes";

/**
 * The fingerprint of a quote version: the ONE place it is made. Saving a
 * draft uses it, and sending a quote (the next slice) must use it too, so a
 * sent version's fingerprint always matches what the customer approves.
 *
 * It is the SHA-256 (hex) of this canonical JSON:
 *   { v: 1, quote: canonicalizeQuote(input), title, customerLines, priceCents, depositCents }
 *
 * Same contents, same fingerprint. A change to the engine input (and so the
 * price), to the lines the customer sees, to the title, to the price or to
 * the deposit gives a different one.
 */
export const FINGERPRINT_FORMAT = 1;

export interface FingerprintParts {
  /** The exact engine input, including the shop rate it was priced at. */
  input: QuoteInput;
  title: string;
  customerLines: readonly CustomerLine[];
  priceCents: number;
  /** 0 when there is no deposit. */
  depositCents: number;
}

export function quoteFingerprint(parts: FingerprintParts): string {
  return sha256Hex(
    canonicalJson({
      v: FINGERPRINT_FORMAT,
      quote: canonicalizeQuote(parts.input),
      title: parts.title,
      // Each line is rebuilt with exactly its three keys, so extra keys never change a fingerprint.
      customerLines: parts.customerLines.map((l) => ({
        description: l.description,
        quantity: l.quantity,
        unit: l.unit,
      })),
      priceCents: parts.priceCents,
      depositCents: parts.depositCents,
    }),
  );
}
