import { NextResponse, type NextRequest } from "next/server";
import { PATH_HEADER, signInHref } from "@/lib/safe-next";
import { LOCAL_SESSION_COOKIE, SECURE_SESSION_COOKIE } from "@/lib/session-cookie";
import { clientAddress } from "@/server/client-address";
import { getRateLimiter, RULES, scaled } from "@/server/rate-limit";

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
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname === "/q" || pathname.startsWith("/q/")) return customerPage(request);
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

/**
 * The customer's quote page (/q/<token>). Never looks at the session: the
 * page is the same for anyone, signed in or not. Limits how often one
 * network address may open quote pages (so a link cannot be scraped or a
 * token guessed at speed), and marks the answer as never to be cached.
 * The path is never logged.
 */
async function customerPage(request: NextRequest) {
  const verdict = await getRateLimiter().hit(
    `quote-page:${clientAddress(request)}`,
    scaled(RULES.quotePagePerAddress),
  );
  if (!verdict.allowed) {
    return new NextResponse(
      "That is a lot of tries in a short time. Wait a minute, then open the link again.",
      {
        status: 429,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Retry-After": String(verdict.retryAfterSeconds),
          "Cache-Control": "no-store",
        },
      },
    );
  }
  const response = NextResponse.next();
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export const config = {
  matcher: ["/app", "/app/:path*", "/welcome", "/q", "/q/:path*"],
};
