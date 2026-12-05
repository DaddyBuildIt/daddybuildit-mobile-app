import { describe, expect, it } from "vitest";
import {
  decide,
  isApiPath,
  isWholeMinutes,
  minutesBetween,
  nextDelayMs,
} from "@/lib/offline/outbox-logic";

const answer = (status: number, error?: { code?: string; message?: string }) =>
  decide({ kind: "response", status, error });

describe("decide", () => {
  it("treats every 2xx as sent", () => {
    for (const s of [200, 201, 202, 204]) expect(answer(s)).toEqual({ action: "sent" });
  });
  it("tries later after no answer, a 5xx, a 408 or a 429", () => {
    expect(decide({ kind: "network" })).toEqual({ action: "retry" });
    for (const s of [500, 502, 503, 504, 408, 429]) expect(answer(s)).toEqual({ action: "retry" });
  });
  it("tries later when something other than our API answered (redirect, odd status)", () => {
    for (const s of [0, 100, 302, 307]) expect(answer(s)).toEqual({ action: "retry" });
  });
  it("stops and keeps everything when signed out", () => {
    expect(answer(401)).toEqual({ action: "signed_out" });
  });
  it("refuses any other 4xx with the server's words", () => {
    expect(answer(400, { code: "invalid", message: "Pick a stage." })).toEqual({
      action: "refuse",
      refusal: { status: 400, code: "invalid", message: "Pick a stage." },
    });
    for (const s of [403, 404, 409, 413, 415, 422]) {
      expect(answer(s, { code: "x", message: "No." }).action).toBe("refuse");
    }
  });
  it("gives a plain message when the server sent none", () => {
    const d = answer(404);
    expect(d).toEqual({
      action: "refuse",
      refusal: { status: 404, code: "refused", message: "The server would not take this entry." },
    });
    expect(answer(400, { code: "bad", message: "   " })).toMatchObject({
      refusal: { code: "bad", message: "The server would not take this entry." },
    });
  });
  it("counts a 409 that says we already have it as sent", () => {
    for (const code of ["idempotency_replay", "already_exists", "duplicate"]) {
      expect(answer(409, { code, message: "Already have it." })).toEqual({ action: "sent" });
    }
  });
  it("refuses a key reused for a different request (a real conflict)", () => {
    expect(answer(409, { code: "idempotency_key_reused", message: "Used." }).action).toBe("refuse");
  });
});

describe("nextDelayMs", () => {
  it("starts at 2 seconds and doubles", () => {
    expect([0, 1, 2, 3, 4, 5].map(nextDelayMs)).toEqual([2000, 2000, 4000, 8000, 16000, 32000]);
  });
  it("never goes past 5 minutes", () => {
    expect(nextDelayMs(9)).toBe(300_000);
    expect(nextDelayMs(10)).toBe(300_000);
    expect(nextDelayMs(1000)).toBe(300_000);
  });
  it("copes with odd input", () => {
    expect(nextDelayMs(-3)).toBe(2000);
    expect(nextDelayMs(Number.NaN)).toBe(2000);
    expect(nextDelayMs(2.9)).toBe(4000);
  });
});

describe("minutesBetween", () => {
  const T = 1_700_000_000_000;
  const plain = (minutes: number) => ({ minutes, capped: false, clockWentBack: false });
  it("rounds half up to whole minutes", () => {
    expect(minutesBetween(T, T + 90_000)).toEqual(plain(2)); // 1.5
    expect(minutesBetween(T, T + 89_999)).toEqual(plain(1));
    expect(minutesBetween(T, T + 10 * 60_000 + 29_999)).toEqual(plain(10));
    expect(minutesBetween(T, T + 10 * 60_000 + 30_000)).toEqual(plain(11));
  });
  it("is at least 1 minute", () => {
    expect(minutesBetween(T, T)).toEqual(plain(1));
    expect(minutesBetween(T, T + 29_000)).toEqual(plain(1));
  });
  it("is cut at seven days and says so", () => {
    expect(minutesBetween(T, T + 10_080 * 60_000)).toEqual(plain(10_080));
    expect(minutesBetween(T, T + 10_081 * 60_000)).toEqual({
      minutes: 10_080,
      capped: true,
      clockWentBack: false,
    });
  });
  it("gives 1 minute when the phone clock went back", () => {
    expect(minutesBetween(T, T - 1)).toEqual({ minutes: 1, capped: false, clockWentBack: true });
  });
});

describe("small checks", () => {
  it("accepts only whole minutes the database allows", () => {
    for (const ok of [1, 45, 10_080]) expect(isWholeMinutes(ok)).toBe(true);
    for (const bad of [0, -1, 1.5, 10_081, Number.NaN, "5", null, undefined]) {
      expect(isWholeMinutes(bad)).toBe(false);
    }
  });
  it("accepts only our own API paths", () => {
    expect(isApiPath("/api/v1/jobs/abc/time-entries")).toBe(true);
    for (const bad of [
      "https://evil.example.com/api/v1/x",
      "//evil.example.com/api/v1/x",
      "/api/v2/x",
      "/api/v1/../x",
      "/api/v1//x",
      "/api/v1/a b",
      "/api/v1/a\\b",
      "",
    ]) {
      expect(isApiPath(bad)).toBe(false);
    }
  });
});
