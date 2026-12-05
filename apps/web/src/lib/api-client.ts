/**
 * How screens call /api/v1. Sends JSON (the API refuses anything else for
 * calls that change data) and always gives back either the data or the
 * API's plain error, never a thrown error for a refused request.
 */

export interface ApiFailure {
  code: string;
  message: string;
  /** Plain messages per field, such as { email: "That does not look like..." }. */
  fields?: Record<string, string>;
}

/** Anything else the API sent next to `error` (a 409 about a price carries the server's numbers). */
export type ApiFailureBody = { error?: ApiFailure } & Record<string, unknown>;

export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: ApiFailure; body?: ApiFailureBody };

const OFFLINE: ApiFailure = {
  code: "offline",
  message: "We could not reach Benchbook. Check your signal and try again.",
};

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  options: { idempotencyKey?: string } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method !== "GET") headers["Content-Type"] = "application/json";
  if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 0, error: OFFLINE };
  }
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    // Not JSON: treated as an error below.
  }
  if (response.ok) return { ok: true, status: response.status, data: data as T };
  const error = (data as { error?: ApiFailure } | null)?.error;
  return {
    ok: false,
    status: response.status,
    error:
      error && typeof error.message === "string"
        ? error
        : { code: "server_error", message: "Something went wrong. Try again in a moment." },
    body: data && typeof data === "object" ? (data as ApiFailureBody) : undefined,
  };
}

export const apiGet = <T>(path: string) => call<T>("GET", path);

export const apiPost = <T>(path: string, body?: unknown, options?: { idempotencyKey?: string }) =>
  call<T>("POST", path, body, options);

export const apiPut = <T>(path: string, body?: unknown, options?: { idempotencyKey?: string }) =>
  call<T>("PUT", path, body, options);

export const apiPatch = <T>(path: string, body?: unknown) => call<T>("PATCH", path, body);

export const apiDelete = <T>(path: string) => call<T>("DELETE", path);
