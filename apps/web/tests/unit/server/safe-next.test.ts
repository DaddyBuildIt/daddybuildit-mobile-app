import { describe, expect, it } from "vitest";
import { safeNext, signInHref } from "@/lib/safe-next";

describe("where to go after signing in", () => {
  it("accepts paths on this site", () => {
    expect(safeNext("/app")).toBe("/app");
    expect(safeNext("/app/quotes?tab=sent#top")).toBe("/app/quotes?tab=sent#top");
    expect(safeNext("/welcome")).toBe("/welcome");
  });

  it.each([
    "https://evil.example/app",
    "//evil.example",
    "///evil.example",
    "/\\evil.example",
    "\\\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "javascript:alert(1)",
    "app",
    "",
    " /app",
    "/sign-in",
    "/sign-in?next=/app",
    "/api/v1/me",
    `/${"a".repeat(600)}`,
  ])("refuses %j", (value) => {
    expect(safeNext(value)).toBeNull();
  });

  it("refuses anything that is not a string", () => {
    expect(safeNext(undefined)).toBeNull();
    expect(safeNext(["/app"])).toBeNull();
    expect(safeNext(42)).toBeNull();
  });

  it("builds the sign-in link only with a safe path", () => {
    expect(signInHref("/app/jobs")).toBe("/sign-in?next=%2Fapp%2Fjobs");
    expect(signInHref("/app")).toBe("/sign-in");
    expect(signInHref("//evil.example")).toBe("/sign-in");
    expect(signInHref(null)).toBe("/sign-in");
  });
});
