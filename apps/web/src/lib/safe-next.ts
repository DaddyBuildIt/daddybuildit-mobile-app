/**
 * Where to go after signing in. Only a path on this site is accepted, such
 * as "/app/quotes?tab=sent". Anything that could lead to another site (a full
 * address, "//other.example", backslashes, odd characters) gives null, and
 * the caller falls back to "/app". This is what stops an open redirect.
 */
export function safeNext(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > 512) return null;
  // One leading slash, and the next character must not be another slash or a backslash.
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return null;
  // No backslashes or control characters anywhere (browsers treat "\" like "/").
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return null;
  const base = "http://benchbook.invalid";
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return null;
  }
  if (url.origin !== base) return null;
  // The sign-in pages and the API are never somewhere to come back to.
  if (/^\/(sign-in|api)(\/|$)/.test(url.pathname)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The sign-in address that comes back to `path` afterwards (when it is safe). */
export function signInHref(path: string | null | undefined): string {
  const next = safeNext(path);
  return next && next !== "/app" ? `/sign-in?next=${encodeURIComponent(next)}` : "/sign-in";
}

/** The request header src/proxy.ts sets to the path being visited, for the layouts' redirects. */
export const PATH_HEADER = "x-bb-path";
