import { NextResponse, type NextRequest } from "next/server";
import { PATH_HEADER, signInHref } from "@/lib/safe-next";
import { contentSecurityPolicy, newNonce } from "@/lib/security-headers";
import { LOCAL_SESSION_COOKIE, SECURE_SESSION_COOKIE } from "@/lib/session-cookie";
import { clientAddress } from "@/server/client-address";
import { getRateLimiter, RULES, scaled } from "@/server/rate-limit";

const CSP = "Content-Security-Policy";

/**
 * Runs before every page (see the matcher at the end).
 *
 * 1. The content policy. Each page gets a fresh nonce. It goes in the policy
 *    on the request, which is where Next reads it to mark its own scripts and
 *    styles, and in the policy on the answer, which is what the browser
 *    enforces. Every page is rendered per request for this (the root layout
 *    waits for the request), so no page is ever built ahead without a nonce.
 *
 * 2. A quick first check for the signed-in pages, before they render. With no
 *    session cookie at all, /app and /welcome go straight to /sign-in
 *    (remembering where the person was headed). This is only the fast path:
 *    the real check, against the database, is in the /app and /welcome
 *    layouts (requireShop / requireUser), and every API route checks for
 *    itself. It also passes the path being visited to those layouts in a
 *    request header, so their redirect to /sign-in can come back to it.
 *
 * 3. The customer's quote page: a limit on how often one address may open it.
 */
export async function proxy(request: NextRequest) {
  const policy = contentSecurityPolicy({
    nonce: newNonce(),
    dev: process.env.NODE_ENV !== "production",
  });
  const headers = new Headers(request.headers);
  headers.set(CSP, policy);
  const response = await answer(request, headers);
  response.headers.set(CSP, policy);
  return response;
}

async function answer(request: NextRequest, headers: Headers): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  if (pathname === "/q" || pathname.startsWith("/q/")) return customerPage(request, headers);
  if (!isSignedInPage(pathname)) return NextResponse.next({ request: { headers } });
  const path = `${pathname}${search}`;
  const hasCookie =
    request.cookies.has(SECURE_SESSION_COOKIE) || request.cookies.has(LOCAL_SESSION_COOKIE);
  if (!hasCookie) {
    return NextResponse.redirect(new URL(signInHref(path), request.url));
  }
  headers.set(PATH_HEADER, path);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function isSignedInPage(pathname: string): boolean {
  return pathname === "/app" || pathname.startsWith("/app/") || pathname === "/welcome";
}

async function customerPage(request: NextRequest, headers: Headers) {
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
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * Every address except the API and plain files: Next's own files under /_next/
 * (scripts, styles, fonts, and the dev server's reload channel), the worker,
 * the manifest and the icons carry the general policy from next.config.ts,
 * which allows no inline script at all.
 */
export const config = {
  matcher: [
    "/((?!api/|_next/|sw\\.js$|manifest\\.webmanifest$|icon\\.svg$|icon-192\\.png$|apple-touch-icon\\.png$|favicon\\.ico$).*)",
  ],
};
