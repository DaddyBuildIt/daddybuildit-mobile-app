/**
 * The decisions of the on-phone outbox, with no browser APIs, so every branch
 * is easy to test. See README.md in this folder for the server contract.
 */

import { OTHER_PERSON } from "../written-by";

export interface Refusal {
  status: number;
  code: string;
  message: string;
}

export interface OutboxItem {
  /** Made on the phone. It is the Idempotency-Key and, for time entries, the body's clientId. */
  id: string;
  userId: string;
  shopId: string;
  method: "POST";
  /** Always starts with /api/v1/. */
  path: string;
  /** JSON. */
  body: unknown;
  /** Milliseconds since 1970. Strictly rising on one phone, so order is kept. */
  createdAt: number;
  attempts: number;
  lastTriedAt: number | null;
  state: "waiting" | "refused";
  refusal: Refusal | null;
}

/** What came back from one send. status 0 with kind "network" means no answer at all. */
export type SendResult =
  | { kind: "network" }
  | { kind: "response"; status: number; error?: { code?: string; message?: string } | null };

export type Decision =
  /** The server has it. Remove the item. */
  | { action: "sent" }
  /** Try later. Keep the item, count the attempt, stop this flush. */
  | { action: "retry" }
  /** Signed out. Keep everything and stop. */
  | { action: "signed_out" }
  /** Someone else is signed in now. Keep everything as it is (it is not theirs) and stop. */
  | { action: "other_person" }
  /** The server will never accept it. Mark it refused and carry on. */
  | { action: "refuse"; refusal: Refusal };

/** 409 answers that mean "we already have this one". The server's replay answer is a 2xx today. */
const ALREADY_HAVE_IT = new Set(["idempotency_replay", "already_exists", "duplicate"]);

const FALLBACK_MESSAGE = "The server would not take this entry.";

export function decide(result: SendResult): Decision {
  if (result.kind === "network") return { action: "retry" };
  const { status } = result;
  if (status >= 200 && status < 300) return { action: "sent" };
  if (status === 401) return { action: "signed_out" };
  if (status === 408 || status === 429 || status >= 500) return { action: "retry" };
  // Anything below 200 or in the 300s is not an answer from our API (a proxy, a redirect). Try later.
  if (status < 400) return { action: "retry" };
  const code = typeof result.error?.code === "string" ? result.error.code : "";
  if (status === 409 && ALREADY_HAVE_IT.has(code)) return { action: "sent" };
  if (status === 409 && code === OTHER_PERSON) return { action: "other_person" };
  const message =
    typeof result.error?.message === "string" && result.error.message.trim() !== ""
      ? result.error.message
      : FALLBACK_MESSAGE;
  return { action: "refuse", refusal: { status, code: code || "refused", message } };
}

/** When another page is sending and we have entries waiting, look again after this long. */
export const BUSY_RETRY_MS = 1_000;

const BASE_DELAY_MS = 2_000;
const MAX_DELAY_MS = 5 * 60_000;

/** How long to wait before the next try, after this many tries so far. 2 seconds, doubling, at most 5 minutes. */
export function nextDelayMs(attempts: number): number {
  const n = Number.isFinite(attempts) ? Math.max(0, Math.floor(attempts)) : 0;
  const exponent = Math.min(Math.max(n - 1, 0), 20);
  return Math.min(BASE_DELAY_MS * 2 ** exponent, MAX_DELAY_MS);
}

export const MAX_ENTRY_MINUTES = 10_080; // seven days, the database limit

export interface TimerMinutes {
  minutes: number;
  /** The timer ran longer than seven days and was cut. */
  capped: boolean;
  /** The phone's clock was set back while the timer ran. */
  clockWentBack: boolean;
}

/** Whole minutes for a timer: rounded half up, at least 1, at most seven days. */
export function minutesBetween(startedAtMs: number, stoppedAtMs: number): TimerMinutes {
  if (stoppedAtMs < startedAtMs) return { minutes: 1, capped: false, clockWentBack: true };
  const rounded = Math.floor((stoppedAtMs - startedAtMs) / 60_000 + 0.5);
  if (rounded > MAX_ENTRY_MINUTES) {
    return { minutes: MAX_ENTRY_MINUTES, capped: true, clockWentBack: false };
  }
  return { minutes: Math.max(1, rounded), capped: false, clockWentBack: false };
}

/** True for a whole number of minutes the database accepts (1 to 10080). */
export function isWholeMinutes(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_ENTRY_MINUTES
  );
}

/** The path rule: our own API only. No host, no dots, no tricks. */
export function isApiPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.startsWith("/api/v1/") &&
    !path.includes("..") &&
    !path.includes("//") &&
    !path.includes("\\") &&
    !/[\s\u0000-\u001f]/.test(path)
  );
}
