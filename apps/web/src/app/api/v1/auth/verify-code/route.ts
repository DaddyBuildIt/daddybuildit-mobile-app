import { api, ApiError, Reply } from "@/server/api";
import { sessionCookie, verifyCode, WRONG_CODE_MESSAGE } from "@/server/auth";
import { VerifyCodeBody } from "@/server/auth-schemas";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/auth/verify-code { email, code }
 *
 * A right code opens a new session and sets the session cookie. Every code
 * that does not work gets one and the same answer: a wrong code, a run-out
 * code, a locked code, and an address that never asked for one. So the answer
 * says nothing about whether a code was asked for that address. The database
 * still counts wrong tries (5 per code) and locks the code after them; the
 * per-caller limit stops guessing across many addresses.
 */
export const POST = api.post({
  auth: "none",
  rateLimit: "signIn",
  body: VerifyCodeBody,
  handler: async ({ body, req }) => {
    const result = await verifyCode(body.email, body.code, req.headers.get("user-agent"));
    if (result.status !== "ok") {
      throw new ApiError(400, "wrong_code", WRONG_CODE_MESSAGE, { code: WRONG_CODE_MESSAGE });
    }
    return new Reply(200, { signedIn: true, hasShop: result.hasShop }, [
      ["Set-Cookie", sessionCookie(result.token, result.expiresAt)],
    ]);
  },
});
