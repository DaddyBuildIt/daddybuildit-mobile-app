/**
 * The security headers, in one place. next.config.ts sends them on every
 * answer, and the proxy (src/proxy.ts) replaces the content policy on every
 * page with one that carries a fresh nonce.
 *
 * No page may run a script that the server did not mark. Next marks its own
 * scripts with the nonce it finds in the content policy of the request (the
 * proxy puts it there), and 'strict-dynamic' lets those marked scripts load
 * the rest of the app's own files. There is no 'unsafe-inline' for scripts,
 * not even in development. Development alone adds 'unsafe-eval' (React uses
 * it to show server errors in the browser) and inline styles (the dev server
 * injects them as it reloads).
 *
 * Plain module, no server-only: next.config.ts imports it too.
 */

export interface PolicyOptions {
  /** The nonce of this page. Without one (an API answer, a file) no inline script or style may run at all. */
  nonce?: string;
  /** True for `next dev`. */
  dev: boolean;
}

export function contentSecurityPolicy({ nonce, dev }: PolicyOptions): string {
  const scripts = ["'self'"];
  if (nonce) scripts.push(`'nonce-${nonce}'`, "'strict-dynamic'");
  if (dev) scripts.push("'unsafe-eval'");
  const styles = ["'self'"];
  if (dev) styles.push("'unsafe-inline'");
  else if (nonce) styles.push(`'nonce-${nonce}'`);
  return [
    "default-src 'self'",
    `script-src ${scripts.join(" ")}`,
    `style-src ${styles.join(" ")}`,
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "media-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** A fresh nonce: 16 random bytes, base64. */
export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/**
 * Sent on every answer. Notes on each:
 * - X-Frame-Options and frame-ancestors 'none': no other site may show the app in a frame.
 * - Referrer-Policy: only our own address (no path) leaves the site. The customer's page
 *   sends none at all (PRIVATE_LINK_HEADERS).
 * - Permissions-Policy: the app uses none of these. A receipt photo is a plain file
 *   picker, which the phone's own camera app fills, so camera=() does not stop it.
 * - Strict-Transport-Security: browsers ignore it over plain http (this machine), and
 *   once the app is hosted on https it keeps every later visit on https for a year.
 *   No "preload": that is a promise to browser makers the owner has not made.
 */
export const PERMISSIONS_POLICY = [
  "accelerometer=()",
  "autoplay=()",
  "browsing-topics=()",
  "camera=()",
  "display-capture=()",
  "geolocation=()",
  "gyroscope=()",
  "hid=()",
  "magnetometer=()",
  "microphone=()",
  "midi=()",
  "payment=()",
  "serial=()",
  "usb=()",
].join(", ");

export const HSTS = "max-age=31536000; includeSubDomains";

export function securityHeaders(dev: boolean): { key: string; value: string }[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy({ dev }) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: PERMISSIONS_POLICY },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    { key: "Strict-Transport-Security", value: HSTS },
  ];
}

/**
 * The customer's quote page and the public approve call carry a private link
 * token. On top of the headers above: send no Referer anywhere (so the token
 * never leaks to another site, the shop's payment page included), ask search
 * engines not to index or follow, and never cache. These come after the
 * headers above, so for these paths they replace the general Referrer-Policy.
 */
export const PRIVATE_LINK_HEADERS = [
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
  { key: "Cache-Control", value: "no-store" },
];
