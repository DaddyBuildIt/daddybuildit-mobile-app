import { createHash, randomBytes } from "node:crypto";

/** SHA-256 of a UTF-8 string, as 64 lower-case hex characters. */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** A long random token for a link or a session cookie (32 bytes, base64url). */
export function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * JSON with object keys sorted at every level and no spaces, so the same
 * value always gives the same text (and the same SHA-256).
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const text = JSON.stringify(value);
    if (text === undefined)
      throw new TypeError("canonicalJson cannot encode undefined or a function");
    return text;
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}
