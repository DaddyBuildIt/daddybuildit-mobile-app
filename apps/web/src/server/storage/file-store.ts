import "server-only";
import { getConfig } from "../config";
import { LocalDiskStore } from "./local-disk";

/**
 * Where uploaded files (receipt photos) live. Routes talk to this interface
 * only, so private object storage can replace the local disk later.
 * Paths are relative, such as shops/<shopId>/receipts/<fileId>.jpg; build them
 * with receiptPath() in local-disk.ts.
 */
export interface FileStore {
  put(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(path: string): Promise<{ bytes: Uint8Array; contentType: string } | null>;
  /** A file that is not there is not an error. */
  delete(path: string): Promise<void>;
}

const KEY = Symbol.for("benchbook.fileStore");
type Holder = { [KEY]?: FileStore };

/** The store of this server process: local disk today. */
export function getFileStore(): FileStore {
  const g = globalThis as Holder;
  return (g[KEY] ??= new LocalDiskStore(getConfig().filesDir));
}

/** Tests only: use another store (or clear it with undefined). */
export function setFileStoreForTests(store: FileStore | undefined): void {
  (globalThis as Holder)[KEY] = store;
}
