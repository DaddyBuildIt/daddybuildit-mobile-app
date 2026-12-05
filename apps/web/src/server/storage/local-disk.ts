import "server-only";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FileStore } from "./file-store";

/**
 * Files on this machine's disk, under one root folder. A file's content type
 * is kept in a small `.type` file beside it. Every path is checked before it
 * touches the disk.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXT = /^[a-z0-9]{1,8}$/;

/** The one way to build a receipt's path: shops/<shopId>/receipts/<fileId>.<ext> */
export function receiptPath(shopId: string, fileId: string, ext: string): string {
  if (!UUID.test(shopId) || !UUID.test(fileId) || !EXT.test(ext)) {
    throw new Error("Bad receipt path parts.");
  }
  return `shops/${shopId}/receipts/${fileId}.${ext}`;
}

export class BadFilePath extends Error {
  constructor() {
    super("That file path is not allowed.");
    this.name = "BadFilePath";
  }
}

export class LocalDiskStore implements FileStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  /** The absolute place for a relative path, or BadFilePath. */
  private locate(relative: string): string {
    if (
      typeof relative !== "string" ||
      relative === "" ||
      relative.includes("\0") ||
      relative.includes("\\") ||
      relative.startsWith("/") ||
      path.isAbsolute(relative) ||
      /^[A-Za-z]:/.test(relative) ||
      relative.split("/").some((part) => part === ".." || part === "." || part === "")
    ) {
      throw new BadFilePath();
    }
    const full = path.resolve(this.root, relative);
    if (!full.startsWith(this.root + path.sep)) throw new BadFilePath();
    return full;
  }

  async put(relative: string, bytes: Uint8Array, contentType: string): Promise<void> {
    const full = this.locate(relative);
    await mkdir(path.dirname(full), { recursive: true });
    // Write beside the file under another name, then rename: a reader sees the old file or the new one.
    const temp = `${full}.${randomBytes(6).toString("hex")}.tmp`;
    const typeTemp = `${full}.type.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(temp, bytes);
      await writeFile(typeTemp, contentType, "utf8");
      await rename(temp, full);
      await rename(typeTemp, `${full}.type`);
    } catch (error) {
      await rm(temp, { force: true });
      await rm(typeTemp, { force: true });
      throw error;
    }
  }

  async get(relative: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
    const full = this.locate(relative);
    try {
      const bytes = await readFile(full);
      let contentType = "application/octet-stream";
      try {
        contentType = (await readFile(`${full}.type`, "utf8")).trim() || contentType;
      } catch {
        // No type note: the plain default is safe.
      }
      return { bytes: new Uint8Array(bytes), contentType };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async delete(relative: string): Promise<void> {
    const full = this.locate(relative);
    await rm(full, { force: true });
    await rm(`${full}.type`, { force: true });
  }
}
