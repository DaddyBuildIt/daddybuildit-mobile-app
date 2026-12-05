import { api, created } from "@/server/api";
import { createFirstShop } from "@/server/auth";
import { CreateShopBody } from "@/server/auth-schemas";
import { resolveShop } from "@/server/context";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/shops { shopName, yourName, timeZone }
 *
 * Makes the signed-in person's first shop, with them as its owner. Safe to
 * repeat: the database makes nothing if they already have a shop, and the
 * existing shop comes back. (So it needs no Idempotency-Key: there is no
 * shop yet to store one under.)
 */
export const POST = api.post({
  auth: "user",
  body: CreateShopBody,
  handler: async (ctx) => {
    await createFirstShop(ctx.token, ctx.body);
    const shop = await resolveShop(ctx);
    return created({
      shop: shop ? { name: shop.shop.name, timeZone: shop.shop.timeZone, role: shop.role } : null,
    });
  },
});
