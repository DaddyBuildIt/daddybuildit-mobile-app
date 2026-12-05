import { NextResponse, type NextRequest } from "next/server";
import { PATH_HEADER, signInHref } from "@/lib/safe-next";
import { LOCAL_SESSION_COOKIE, SECURE_SESSION_COOKIE } from "@/lib/session-cookie";

/**
 * A quick first check for the signed-in pages, before they render.
 *
 * With no session cookie at all, /app and /welcome go straight to /sign-in
 * (remembering where the person was headed). This is only the fast path:
 * the real check, against the database, is in the /app and /welcome layouts
 * (requireShop / requireUser), and every API route checks for itself.
 *
 * It also passes the path being visited to those layouts in a request
 * header, so their redirect to /sign-in can come back to it.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const path = `${pathname}${search}`;
  const hasCookie =
    request.cookies.has(SECURE_SESSION_COOKIE) || request.cookies.has(LOCAL_SESSION_COOKIE);
  if (!hasCookie) {
    return NextResponse.redirect(new URL(signInHref(path), request.url));
  }
  const headers = new Headers(request.headers);
  headers.set(PATH_HEADER, path);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = {
  matcher: ["/app", "/app/:path*", "/welcome"],
};
