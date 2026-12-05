import { api, ApiError, Reply } from "@/server/api";
import { sessionCookie, verifyCode } from "@/server/auth";
import { VerifyCodeBody } from "@/server/auth-schemas";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/auth/verify-code { email, code }
 *
 * A right code opens a new session and sets the session cookie. A wrong,
 * run-out or locked code each get their own plain message. The database
 * counts wrong tries (5 per code); the per-caller limit stops guessing across
 * many addresses.
 */
export const POST = api.post({
  auth: "none",
  rateLimit: "signIn",
  body: VerifyCodeBody,
  handler: async ({ body, req }) => {
    const result = await verifyCode(body.email, body.code, req.headers.get("user-agent"));
    switch (result.status) {
      case "ok":
        return new Reply(200, { signedIn: true, hasShop: result.hasShop }, [
          ["Set-Cookie", sessionCookie(result.token, result.expiresAt)],
        ]);
      case "invalid": {
        const n = result.attemptsLeft;
        const message =
          n > 0
            ? `That code is not right. You can try ${n} more ${n === 1 ? "time" : "times"}.`
            : "That code is not right. Ask for a new code.";
        throw new ApiError(400, "wrong_code", message, { code: message });
      }
      case "expired": {
        const message = "That code has run out. Ask for a new one.";
        throw new ApiError(400, "code_expired", message, { code: message });
      }
      case "locked": {
        const message =
          "That code was tried too many times, so it no longer works. Ask for a new one.";
        throw new ApiError(400, "code_locked", message, { code: message });
      }
    }
  },
});
