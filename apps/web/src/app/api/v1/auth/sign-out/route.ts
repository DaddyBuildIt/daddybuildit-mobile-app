import { api, Reply } from "@/server/api";
import { clearedSessionCookie, signOut } from "@/server/auth";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/auth/sign-out
 *
 * Ends the session in the database (so the old cookie never works again,
 * even if it was copied) and clears the cookie. Fine to call when already
 * signed out.
 */
export const POST = api.post({
  auth: "none",
  handler: async ({ sessionToken }) => {
    await signOut(sessionToken);
    return new Reply(200, { signedOut: true }, [["Set-Cookie", clearedSessionCookie()]]);
  },
});
