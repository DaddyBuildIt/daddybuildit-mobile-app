import "server-only";
import { createHmac, randomBytes, randomInt } from "node:crypto";

/**
 * The secrets of sign-in. The database never sees a code or a token, only
 * the keyed hashes made here.
 */

/**
 * A 6-digit sign-in code, "000000" to "999999", each equally likely.
 * crypto.randomInt draws from the system's secure source and rejects values
 * that would make some numbers more likely (no modulo bias).
 */
export function generateCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/** A session token: 32 random bytes from the secure source, base64url (43 characters). */
export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export type HashPurpose = "code" | "session";

/**
 * HMAC-SHA-256 of `value` with SESSION_SECRET, as 64 lower-case hex
 * characters (the shape the database checks). The purpose is mixed in so a
 * code hash can never be used as a session hash or the other way round.
 */
export function keyedHash(secret: string, purpose: HashPurpose, value: string): string {
  return createHmac("sha256", secret).update(`benchbook:${purpose}:${value}`, "utf8").digest("hex");
}
