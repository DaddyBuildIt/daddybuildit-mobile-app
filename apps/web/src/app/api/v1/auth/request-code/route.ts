import { api, ApiError } from "@/server/api";
import { requestCode } from "@/server/auth";
import { RequestCodeBody } from "@/server/auth-schemas";
import { CODE_MINUTES } from "@/server/email";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/auth/request-code { email }
 *
 * Emails a 6-number code. The answer is the same whether the address has an
 * account or not, and the same when that address has asked for too many
 * codes this hour, or has had 20 wrong tries today (then no email goes out),
 * so it tells no one anything about
 * an address. Only the per-caller limit says "wait a bit", which is about the
 * caller, not the address.
 */
export const POST = api.post({
  auth: "none",
  rateLimit: "signIn",
  body: RequestCodeBody,
  handler: async ({ body }) => {
    const result = await requestCode(body.email);
    if (result === "invalid_email") {
      const message = "That does not look like an email address. Check it and try again.";
      throw new ApiError(400, "invalid", message, { email: message });
    }
    return {
      ok: true,
      message: `Check your email for a 6-number code. It works for ${CODE_MINUTES} minutes.`,
    };
  },
});
