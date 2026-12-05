import { z } from "zod";
import { api, ApiError } from "@/server/api";
import { INACTIVE_LINK } from "@/lib/sending";
import { approvePublicQuote } from "@/server/public-quote";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/public/quotes/approve { token, fingerprint, typedName }
 *
 * The customer's approval. Anyone may call it (no sign-in), from our own
 * page only (the cross-site check), at most 10 times in 10 minutes per
 * network address. The token's hash, the fingerprint the page showed, the
 * typed name, the caller's address and device text go to the database's
 * own approve function, which decides.
 *
 *   200 { status: "approved", approvedAt }
 *   200 { status: "already_approved", approvedAt }   (not an error for the customer)
 *   404 { error: { code: "link_not_active", message } }  unknown, ended, turned off,
 *        replaced or malformed: one answer for all, and a malformed token never
 *        reaches the database
 *   409 { error: { code: "quote_changed", message } }   the fingerprint is not this link's
 *   400 { error: { code: "invalid_name", message, fields: { typedName } } }
 */
export const POST = api.post({
  auth: "none",
  rateLimit: "approve",
  body: z.object({
    token: z.string({ error: INACTIVE_LINK }).max(200, { error: INACTIVE_LINK }),
    fingerprint: z.string({ error: "Reload the page and try again." }).max(200),
    typedName: z
      .string({ error: "Type your name to approve." })
      .max(1000, { error: "Your name can be at most 200 characters." }),
  }),
  handler: async ({ body, req, clientAddress }) => {
    const outcome = await approvePublicQuote({
      token: body.token,
      fingerprint: body.fingerprint,
      typedName: body.typedName,
      address: clientAddress,
      device: req.headers.get("user-agent"),
    });
    switch (outcome.status) {
      case "approved":
      case "already_approved":
        return { status: outcome.status, approvedAt: outcome.approvedAt };
      case "fingerprint_mismatch":
        throw new ApiError(
          409,
          "quote_changed",
          "This quote has changed since this page was opened. Ask the shop for the new link.",
        );
      case "invalid_name": {
        const message = "Type your name, up to 200 characters, to approve.";
        throw new ApiError(400, "invalid_name", message, { typedName: message });
      }
      default:
        throw new ApiError(404, "link_not_active", INACTIVE_LINK);
    }
  },
});
