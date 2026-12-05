import "server-only";
import { ApiError } from "./api";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The 404 for a row that is not there, or belongs to another shop (the two
 * look the same, on purpose). An id that is not even an id is the same 404.
 */
export function notFound(what: string): ApiError {
  return new ApiError(404, "not_found", `We could not find that ${what}.`);
}

/** Returns the id, or throws the plain 404, so a bad id never reaches the database. */
export function idOr404(id: string, what: string): string {
  if (!UUID.test(id)) throw notFound(what);
  return id;
}
