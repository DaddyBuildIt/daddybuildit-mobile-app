import { z } from "zod";
import { api, ApiError, Reply } from "@/server/api";
import { clearedSessionCookie, signOut } from "@/server/auth";
import { resolveShop } from "@/server/context";
import { removeBytes } from "@/server/jobs/expenses";

export const dynamic = "force-dynamic";

const normalize = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * POST /api/v1/shop/delete { shopNameTyped }
 *
 * Owners only. The typed name must match the shop's name (spaces and capital
 * letters do not matter). Calls the database's `delete_shop`, which removes
 * every row of the shop and the people who belonged to no other shop (their
 * sessions go with them). Once that has committed, the bytes of the shop's
 * stored files (receipt photos) are removed from the file store. Then the
 * session is ended and its cookie cleared.
 *
 * Uses `auth: "user"` rather than "shop" only because it needs the session
 * token to end the session; the shop and role are still read on the server.
 * No Idempotency-Key: a repeat finds no shop and is refused.
 */
export const POST = api.post({
  auth: "user",
  body: z.object({
    shopNameTyped: z
      .string({ error: "Type the name of your shop to confirm." })
      .max(200, { error: "That is longer than a shop's name." }),
  }),
  handler: async ({ body, user, token }) => {
    const ctx = await resolveShop({ user, token });
    if (!ctx) throw new ApiError(409, "no_shop", "There is no shop to delete.");
    if (ctx.role !== "owner") {
      throw new ApiError(
        403,
        "not_owner",
        "Only the owner of the shop can delete it. Ask the owner to do it.",
      );
    }
    if (normalize(body.shopNameTyped) !== normalize(ctx.shop.name)) {
      throw new ApiError(
        400,
        "name_does_not_match",
        "That is not the shop's name, so nothing was deleted. Type it exactly as shown.",
        { shopNameTyped: "That is not the shop's name." },
      );
    }
    const stored = await ctx.run(async (tx) => {
      // Where the shop's files (receipt photos) are kept, read before their rows go.
      const files = await tx.query<{ storage_path: string }>(
        "select storage_path from app.files where org_id = $1",
        [ctx.shop.id],
      );
      await tx.query("select app.delete_shop($1)", [ctx.shop.id]);
      return files.rows.map((f) => f.storage_path);
    });
    // Committed: the rows are gone for good, so the files' bytes go too.
    for (const path of stored) await removeBytes(path);
    await signOut(token); // already gone if the person had no other shop; harmless then
    return new Reply(200, { deleted: true }, [["Set-Cookie", clearedSessionCookie()]]);
  },
});
