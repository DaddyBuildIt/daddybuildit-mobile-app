/**
 * The session cookie's name. Shared by the server and src/proxy.ts (which
 * must stay small and import nothing from src/server).
 *
 * - On https the cookie is `__Host-bb_session`: browsers then insist on
 *   Secure, Path=/ and no Domain, so no other site or subdomain can set or
 *   overwrite it.
 * - On http://127.0.0.1 or localhost (this machine and the browser tests
 *   only; the config refuses plain http anywhere else in production) it is
 *   `bb_session` without Secure, because a __Host- cookie must be Secure.
 */
export const SECURE_SESSION_COOKIE = "__Host-bb_session";
export const LOCAL_SESSION_COOKIE = "bb_session";

export function sessionCookieName(secure: boolean): string {
  return secure ? SECURE_SESSION_COOKIE : LOCAL_SESSION_COOKIE;
}

/** The value of one cookie from a Cookie header, or undefined. The first one wins. */
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      const value = part.slice(eq + 1).trim();
      return value === "" ? undefined : value;
    }
  }
  return undefined;
}
