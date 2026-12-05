import { latestOutboxMessage, testHooksEnabled } from "@/server/test-hooks";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/test/outbox?email=...  (browser tests only)
 *
 * The newest message in the mail outbox for an address, so a browser test
 * can read its sign-in code. It exists only when BB_TEST_HOOKS=1 and the
 * database is the in-process one; otherwise it is a plain 404, the same as
 * any address that does not exist.
 */
export async function GET(req: Request): Promise<Response> {
  if (!testHooksEnabled()) {
    return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const email = new URL(req.url).searchParams.get("email") ?? "";
  const message = await latestOutboxMessage(email);
  return Response.json(message ?? { error: { code: "not_found", message: "No message." } }, {
    status: message ? 200 : 404,
    headers: { "Cache-Control": "no-store" },
  });
}
