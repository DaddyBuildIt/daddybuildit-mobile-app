/**
 * Who a call from the phone belongs to. The on-phone outbox keeps every entry
 * under the person and shop that saved it, and sends those two ids with it in
 * these headers. The API refuses the call (409 `other_person`) when someone
 * else is signed in now, before it does anything else, so one person's saved
 * time can never be logged under another person's sign-in, whatever a page
 * does. A call without the headers is checked as before (nothing extra).
 *
 * Shared by the browser (api-client, outbox) and the server (api.ts). No
 * server or browser APIs here.
 */

export const PERSON_HEADER = "X-Benchbook-Person";
export const SHOP_HEADER = "X-Benchbook-Shop";

/** The error code of that refusal. The outbox keeps the entry: it is not this person's. */
export const OTHER_PERSON = "other_person";

export const OTHER_PERSON_MESSAGE =
  "This was saved on this phone by someone else. It stays on the phone until they sign in.";

export interface WrittenBy {
  userId: string;
  shopId: string;
}

/** The headers for a call made for this person and shop. */
export function writtenByHeaders(who: WrittenBy): Record<string, string> {
  return { [PERSON_HEADER]: who.userId, [SHOP_HEADER]: who.shopId };
}

const read = (headers: Headers, name: string): string | null => {
  const value = headers.get(name)?.trim();
  return value ? value : null;
};

/**
 * True when the call says it was written by another person (or for another
 * shop) than the one signed in now. A header that is not there is not checked.
 * `shopId: null` means the signed-in person has no shop: a call written for a
 * shop is then someone else's too.
 */
export function writtenByOther(
  headers: Headers,
  now: { userId: string } | { shopId: string | null },
): boolean {
  if ("userId" in now) {
    const person = read(headers, PERSON_HEADER);
    return person !== null && person !== now.userId;
  }
  const shop = read(headers, SHOP_HEADER);
  return shop !== null && shop !== now.shopId;
}
