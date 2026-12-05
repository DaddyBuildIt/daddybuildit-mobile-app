// "Export everything" and "Restore from an export".
import type { AppState } from "./types";
import { parseState, ShapeError } from "./validate";
import { isRecord } from "./util";

export const EXPORT_FORMAT = 1;

export interface ExportDoc {
  benchbook: "export";
  format: number;
  engineVersion: string;
  exportedAt: string;
  shop: AppState["shop"];
  misc: AppState["misc"];
  quotes: AppState["quotes"][string][];
  jobs: AppState["jobs"][string][];
}

export function buildExport(state: AppState, engineVersion: string, exportedAt: string): ExportDoc {
  return {
    benchbook: "export",
    format: EXPORT_FORMAT,
    engineVersion,
    exportedAt,
    shop: state.shop,
    misc: state.misc,
    quotes: Object.values(state.quotes),
    jobs: Object.values(state.jobs),
  };
}

export function exportText(state: AppState, engineVersion: string, exportedAt: string): string {
  return JSON.stringify(buildExport(state, engineVersion, exportedAt), null, 2);
}

/** Read an export. Throws ShapeError with a plain reason when it does not fit. */
export function parseExport(text: string): AppState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ShapeError(
      "That is not a Benchbook export. Paste the whole text, from the first { to the last }.",
    );
  }
  if (!isRecord(raw) || raw.benchbook !== "export") {
    throw new ShapeError("That is not a Benchbook export.");
  }
  if (raw.format !== EXPORT_FORMAT) {
    throw new ShapeError("This export was made by a different version and cannot be read here.");
  }
  const toRecord = (list: unknown, what: string) => {
    if (!Array.isArray(list)) throw new ShapeError(`${what} should be a list.`);
    const out: Record<string, unknown> = {};
    for (const item of list) {
      const id = isRecord(item) ? item.id : undefined;
      if (typeof id !== "string") throw new ShapeError(`${what} has an item with no id.`);
      if (id in out) throw new ShapeError(`${what} has the same id twice.`);
      out[id] = item;
    }
    return out;
  };
  return parseState({
    shop: raw.shop,
    misc: raw.misc,
    quotes: toRecord(raw.quotes, "Quotes"),
    jobs: toRecord(raw.jobs, "Jobs"),
    deleted: {},
  });
}
