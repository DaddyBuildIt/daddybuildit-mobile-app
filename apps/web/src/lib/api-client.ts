/**
 * How screens call /api/v1. Sends JSON (the API refuses anything else for
 * calls that change data) and always gives back either the data or the
 * API's plain error, never a thrown error for a refused request.
 */

import { notifyJobsChanged } from "@/lib/offline/changes";
import { changesKeptJobs } from "@/lib/offline/kept-jobs";
import { isGatedAction, PLAN_LIMIT_CODE, planHref } from "./plan";
import { writtenByHeaders, type WrittenBy } from "./written-by";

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

interface CallOptions {
  idempotencyKey?: string;
  /**
   * The person and shop this call was made for (see written-by.ts). The API
   * refuses it with 409 `other_person` when someone else is signed in now.
   */
  writtenBy?: WrittenBy;
}

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  options: CallOptions = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method !== "GET") headers["Content-Type"] = "application/json";
  if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
  if (options.writtenBy) Object.assign(headers, writtenByHeaders(options.writtenBy));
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
  if (response.ok) {
    // A job started or changed: the jobs kept for the no-signal timer need a refresh.
    if (changesKeptJobs(method, path)) notifyJobsChanged();
    return { ok: true, status: response.status, data: data as T };
  }
  const error = (data as { error?: ApiFailure } | null)?.error;
  if (error) sendToPlanIfLimited(error.code, data);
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

/**
 * A refused action (the free plan's limit) sends the maker to the Plan
 * screen, which says which action was refused. The caller still gets the
 * plain failure, so its own message shows for the moment before the move.
 */
function sendToPlanIfLimited(code: string, body: unknown): void {
  if (code !== PLAN_LIMIT_CODE || typeof window === "undefined") return;
  const action = (body as { action?: unknown } | null)?.action;
  window.location.assign(planHref(isGatedAction(action) ? action : undefined));
}

export const apiGet = <T>(path: string, options?: Pick<CallOptions, "writtenBy">) =>
  call<T>("GET", path, undefined, options);

export const apiPost = <T>(path: string, body?: unknown, options?: CallOptions) =>
  call<T>("POST", path, body, options);

export const apiPut = <T>(path: string, body?: unknown, options?: { idempotencyKey?: string }) =>
  call<T>("PUT", path, body, options);

export const apiPatch = <T>(path: string, body?: unknown) => call<T>("PATCH", path, body);

export const apiDelete = <T>(path: string) => call<T>("DELETE", path);

/**
 * A POST whose body is a file's own bytes (a receipt photo), not JSON. Errors
 * come back as the API's plain error, the same as every other call here.
 */
export async function apiUpload<T>(path: string, file: Blob): Promise<ApiResult<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": file.type || "application/octet-stream",
      },
      body: file,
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
  };
}

/** A POST whose answer is a file to save, such as the export. Errors come back as the API's plain error. */
export async function apiPostFile(
  path: string,
  body?: unknown,
): Promise<{ ok: true; blob: Blob; filename: string } | { ok: false; error: ApiFailure }> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, error: OFFLINE };
  }
  if (!response.ok) {
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      // Not JSON: a calm message below.
    }
    const error = (data as { error?: ApiFailure } | null)?.error;
    return {
      ok: false,
      error:
        error && typeof error.message === "string"
          ? error
          : { code: "server_error", message: "Something went wrong. Try again in a moment." },
    };
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "benchbook-export.json";
  return { ok: true, blob: await response.blob(), filename };
}

/** Hands a blob to the browser as a download. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
