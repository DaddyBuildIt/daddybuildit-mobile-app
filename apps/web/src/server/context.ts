import "server-only";
import { withUser, type Db } from "@benchbook/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { readCookie } from "@/lib/session-cookie";
import { PATH_HEADER, safeNext, signInHref } from "@/lib/safe-next";
import { cookieName, userFromToken, type SessionUser } from "./auth";
import { getDb } from "./db";

/**
 * The request context: who is signed in, their shop and their role, and a
 * way to run database work as them.
 *
 * The shop always comes from the person's membership, read on the server.
 * Nothing the client sends (a body field, a header, a query value) ever
 * chooses the shop.
 *
 * - In pages and layouts: `getSession()`, `requireUser()`, `requireShop()`.
 *   The two `require` ones redirect (to /sign-in, or to /welcome when there
 *   is no shop yet).
 * - In API routes: the `api` wrapper (src/server/api.ts) resolves the same
 *   things and hands them to the route; routes never read cookies.
 */

export type ShopRole = "owner" | "member";

export interface Shop {
  id: string;
  name: string;
  timeZone: string;
}

export interface UserContext {
  user: SessionUser;
  /** The raw session token from the cookie. Only for auth functions; never log it. */
  token: string;
}

export interface ShopContext extends UserContext {
  shop: Shop;
  role: ShopRole;
  /**
   * Runs `fn` in one transaction as this person (role bb_app, row security
   * on). Use only the `tx` it gives you. Every row you write carries
   * `org_id = shop.id`; filter reads by `org_id = shop.id` as well, so a
   * route stays right when one person can belong to several shops.
   */
  run<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
}

/** The signed-in person for a cookie token, or null. */
export async function resolveUser(token: string | undefined): Promise<UserContext | null> {
  const user = await userFromToken(token);
  return user && token ? { user, token } : null;
}

/**
 * The person's shop and role, or null when they have none yet.
 *
 * Version one has one shop per person. To add a shop switch later, pass the
 * chosen shop id (from a cookie, say) as `preferredShopId`: it is used only
 * when the person is a member of it, so routes do not change.
 *
 * `db` is the connection to use (a transaction handle inside the wrapper).
 */
export async function resolveShop(
  ctx: UserContext,
  options: { db?: Db; preferredShopId?: string } = {},
): Promise<ShopContext | null> {
  const db = options.db ?? (await getDb());
  const rows = await withUser(db, ctx.user.id, async (tx) => {
    const r = await tx.query<{ org_id: string; role: ShopRole; name: string; time_zone: string }>(
      `select m.org_id, m.role, o.name, o.time_zone
         from app.memberships m join app.organizations o on o.id = m.org_id
        where m.user_id = app.current_user_id()
        order by m.created_at, m.org_id`,
    );
    return r.rows;
  });
  const picked = rows.find((r) => r.org_id === options.preferredShopId) ?? rows[0];
  if (!picked) return null;
  return {
    ...ctx,
    shop: { id: picked.org_id, name: picked.name, timeZone: picked.time_zone },
    role: picked.role,
    run: (fn) => withUser(db, ctx.user.id, fn),
  };
}

// ---------------------------------------------------------------------------
// Pages and layouts
// ---------------------------------------------------------------------------

/** The signed-in person for this request, or null. Looked up once per request. */
export const getSession = cache(async (): Promise<UserContext | null> => {
  // Read from the raw header, exactly as the API wrapper does.
  const header = (await headers()).get("cookie");
  return resolveUser(readCookie(header, cookieName()));
});

async function visitingPath(): Promise<string | null> {
  return safeNext((await headers()).get(PATH_HEADER));
}

/** The signed-in person, or a redirect to /sign-in that comes back here afterwards. */
export async function requireUser(): Promise<UserContext> {
  const session = await getSession();
  if (!session) redirect(signInHref(await visitingPath()));
  return session;
}

/** The person's shop context, or a redirect to /sign-in or /welcome. */
export const requireShop = cache(async (): Promise<ShopContext> => {
  const session = await requireUser();
  const shop = await resolveShop(session);
  if (!shop) {
    const next = await visitingPath();
    redirect(next && next !== "/app" ? `/welcome?next=${encodeURIComponent(next)}` : "/welcome");
  }
  return shop;
});
