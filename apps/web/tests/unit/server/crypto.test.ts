// @vitest-environment node
import { describe, expect, it } from "vitest";
import { generateCode, keyedHash, newSessionToken } from "@/server/crypto";

describe("sign-in codes", () => {
  it("are always exactly 6 digits, leading zeros kept", () => {
    for (let i = 0; i < 5000; i++) expect(generateCode()).toMatch(/^\d{6}$/);
  });

  it("use every digit about equally in every position (no bias toward low numbers)", () => {
    const n = 30_000;
    const counts = Array.from({ length: 6 }, () => Array<number>(10).fill(0));
    let belowHalf = 0;
    for (let i = 0; i < n; i++) {
      const code = generateCode();
      if (Number(code) < 500_000) belowHalf++;
      for (let p = 0; p < 6; p++) counts[p]![Number(code[p])]!++;
    }
    // Each digit is expected n/10 = 3,000 times per position. A fair source stays
    // well within 15% of that; a modulo-biased or broken one does not.
    for (const position of counts) {
      for (const c of position) {
        expect(c).toBeGreaterThan((n / 10) * 0.85);
        expect(c).toBeLessThan((n / 10) * 1.15);
      }
    }
    expect(belowHalf / n).toBeGreaterThan(0.47);
    expect(belowHalf / n).toBeLessThan(0.53);
  });

  it("do not repeat in a short run", () => {
    const seen = new Set(Array.from({ length: 200 }, generateCode));
    expect(seen.size).toBeGreaterThan(190);
  });
});

describe("session tokens", () => {
  it("are 32 random bytes (43 base64url characters) and never repeat", () => {
    const tokens = Array.from({ length: 1000 }, newSessionToken);
    for (const t of tokens) {
      expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(t, "base64url")).toHaveLength(32);
    }
    expect(new Set(tokens).size).toBe(tokens.length);
  });
});

describe("keyed hashes", () => {
  const a = "a".repeat(40);
  const b = "b".repeat(40);

  it("are 64 lower-case hex characters, the shape the database checks", () => {
    expect(keyedHash(a, "code", "123456")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("are the same for the same secret and value", () => {
    expect(keyedHash(a, "code", "123456")).toBe(keyedHash(a, "code", "123456"));
  });

  it("differ with a different secret, so a stolen database alone cannot test codes", () => {
    expect(keyedHash(a, "code", "123456")).not.toBe(keyedHash(b, "code", "123456"));
  });

  it("differ between codes and session tokens", () => {
    expect(keyedHash(a, "code", "123456")).not.toBe(keyedHash(a, "session", "123456"));
  });

  it("are not a plain SHA-256 of the value", async () => {
    const { createHash } = await import("node:crypto");
    const plain = createHash("sha256").update("123456").digest("hex");
    expect(keyedHash(a, "code", "123456")).not.toBe(plain);
  });
});
