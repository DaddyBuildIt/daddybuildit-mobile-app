/**
 * The shop's settings for sending quotes: its own payment link and how long
 * a quote link works. Checked the same way on the screen and on the server.
 */

export const VALID_DAYS = { min: 1, max: 365 } as const;
export const PAYMENT_LINK_MAX = 500;

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

/**
 * A payment link must be a plain https address of another site's payment
 * page: no spaces, no user name or password in it, at most 500 characters.
 * Blank means none.
 */
export function checkPaymentLink(text: string): Checked<string | null> {
  const value = text.trim();
  if (value === "") return { ok: true, value: null };
  if (value.length > PAYMENT_LINK_MAX) {
    return { ok: false, message: `A payment link can be at most ${PAYMENT_LINK_MAX} characters.` };
  }
  // No spaces or control characters anywhere.
  if (/[\s\u0000-\u001f\u007f]/.test(value)) {
    return { ok: false, message: "A payment link cannot have spaces in it." };
  }
  if (!/^https:\/\//i.test(value)) {
    return { ok: false, message: "A payment link must start with https://" };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, message: "That does not look like a web address. Copy it again." };
  }
  if (url.protocol !== "https:" || !url.hostname.includes(".")) {
    return { ok: false, message: "That does not look like a web address. Copy it again." };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, message: "A payment link cannot hold a user name or password." };
  }
  // The database wants it to start with lower-case https://.
  return { ok: true, value: value.replace(/^https:\/\//i, "https://") };
}

export function checkValidDays(text: string): Checked<number> {
  const value = text.trim();
  if (!/^\d+$/.test(value)) return { ok: false, message: "Use a whole number of days, like 30." };
  const days = Number(value);
  if (days < VALID_DAYS.min || days > VALID_DAYS.max) {
    return { ok: false, message: `Pick from ${VALID_DAYS.min} to ${VALID_DAYS.max} days.` };
  }
  return { ok: true, value: days };
}

export interface QuoteSettings {
  paymentLink: string | null;
  quoteValidDays: number;
}
