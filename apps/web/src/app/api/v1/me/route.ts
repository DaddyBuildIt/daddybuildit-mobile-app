import { api } from "@/server/api";
import { resolveShop } from "@/server/context";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/me
 *
 * Who is signed in, and their shop (null when they have not set one up yet).
 * Signed out: 401.
 */
export const GET = api.get({
  auth: "user",
  handler: async (ctx) => {
    const shop = await resolveShop(ctx);
    return {
      user: { email: ctx.user.email, name: ctx.user.name },
      shop: shop ? { name: shop.shop.name, timeZone: shop.shop.timeZone, role: shop.role } : null,
    };
  },
});
