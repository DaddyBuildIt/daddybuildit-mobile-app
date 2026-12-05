import "server-only";

/**
 * The caller's network address, for per-address limits. The last entry of
 * X-Forwarded-For is the one added by the nearest proxy (Next itself fills
 * it from the connection when it is missing). See docs/DECISIONS.md for what
 * to check when the app is hosted.
 */
export function clientAddress(req: { headers: Headers }): string {
  const parts = (req.headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.at(-1)?.slice(0, 64) || "unknown";
}
