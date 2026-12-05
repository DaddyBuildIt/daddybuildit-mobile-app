// @vitest-environment node
import { mkdtemp, readdir, rm, stat, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "@/server/config";
import { getFileStore, setFileStoreForTests } from "@/server/storage/file-store";
import { MAX_RECEIPT_BYTES, sniffImage } from "@/server/storage/images";
import { BadFilePath, LocalDiskStore, receiptPath } from "@/server/storage/local-disk";

const SHOP = "11111111-1111-4111-8111-111111111111";
const FILE = "22222222-2222-4222-8222-222222222222";

let dir: string;
let root: string;
let store: LocalDiskStore;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "bb-files-"));
  root = path.join(dir, "files");
  store = new LocalDiskStore(root);
});
afterEach(async () => {
  setFileStoreForTests(undefined);
  await rm(dir, { recursive: true, force: true });
});

const bytes = (...n: number[]) => new Uint8Array(n);

describe("receiptPath", () => {
  it("builds shops/<shopId>/receipts/<fileId>.<ext>", () => {
    expect(receiptPath(SHOP, FILE, "jpg")).toBe(`shops/${SHOP}/receipts/${FILE}.jpg`);
  });
  it("refuses parts that could change the path", () => {
    expect(() => receiptPath("../x", FILE, "jpg")).toThrow();
    expect(() => receiptPath(SHOP, `${FILE}/..`, "jpg")).toThrow();
    expect(() => receiptPath(SHOP, FILE, "jpg/../../x")).toThrow();
    expect(() => receiptPath(SHOP, FILE, "")).toThrow();
  });
});

describe("local disk store", () => {
  it("round trips bytes and content type", async () => {
    const p = receiptPath(SHOP, FILE, "png");
    expect(await store.get(p)).toBeNull();
    await store.put(p, bytes(1, 2, 3, 250), "image/png");
    const got = await store.get(p);
    expect(got?.contentType).toBe("image/png");
    expect(Array.from(got!.bytes)).toEqual([1, 2, 3, 250]);
  });

  it("replaces a file in one step", async () => {
    const p = receiptPath(SHOP, FILE, "png");
    await store.put(p, bytes(1), "image/png");
    await store.put(p, bytes(9, 9), "image/webp");
    const got = await store.get(p);
    expect(Array.from(got!.bytes)).toEqual([9, 9]);
    expect(got!.contentType).toBe("image/webp");
  });

  it("leaves no temporary file behind", async () => {
    const p = receiptPath(SHOP, FILE, "jpg");
    await store.put(p, bytes(1, 2), "image/jpeg");
    const names = await readdir(path.join(root, "shops", SHOP, "receipts"));
    expect(names.filter((n) => n.endsWith(".tmp"))).toEqual([]);
    expect(names.sort()).toEqual([`${FILE}.jpg`, `${FILE}.jpg.type`]);
  });

  it("leaves no temporary file when a write fails", async () => {
    // A folder sits where the file would go, so the final rename fails.
    const p = receiptPath(SHOP, FILE, "jpg");
    await mkdir(path.join(root, p), { recursive: true });
    await expect(store.put(p, bytes(1), "image/jpeg")).rejects.toThrow();
    const names = await readdir(path.join(root, "shops", SHOP, "receipts"));
    expect(names.filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("deletes, and deleting twice or a missing file is fine", async () => {
    const p = receiptPath(SHOP, FILE, "jpg");
    await store.put(p, bytes(1), "image/jpeg");
    await store.delete(p);
    expect(await store.get(p)).toBeNull();
    await expect(store.delete(p)).resolves.toBeUndefined();
    await expect(store.delete(`shops/${SHOP}/receipts/never-was.jpg`)).resolves.toBeUndefined();
    const names = await readdir(path.join(root, "shops", SHOP, "receipts"));
    expect(names).toEqual([]);
  });

  describe("bad paths", () => {
    const bad: [string, string][] = [
      ["absolute", "/etc/passwd"],
      ["absolute, the same place as the root", "/tmp/files/a.jpg"],
      ["parent folder", "../outside.jpg"],
      ["parent folder in the middle", "shops/../../outside.jpg"],
      ["only parent", ".."],
      ["backslash", "shops\\x\\a.jpg"],
      ["backslash parent", "..\\outside.jpg"],
      ["NUL", "shops/x\0.jpg"],
      ["empty", ""],
      ["dot parts", "shops/./a.jpg"],
      ["double slash", "shops//a.jpg"],
      ["trailing slash", "shops/a/"],
      ["drive letter", "C:/windows/a.jpg"],
      ["the root itself", "."],
    ];
    for (const [label, p] of bad) {
      it(`refuses ${label}`, async () => {
        await expect(store.put(p, bytes(1), "image/jpeg")).rejects.toBeInstanceOf(BadFilePath);
        await expect(store.get(p)).rejects.toBeInstanceOf(BadFilePath);
        await expect(store.delete(p)).rejects.toBeInstanceOf(BadFilePath);
      });
    }
    it("writes nothing outside the root for any of them", async () => {
      for (const [, p] of bad) await store.put(p, bytes(1), "image/jpeg").catch(() => {});
      expect((await readdir(dir)).filter((n) => n !== "files")).toEqual([]);
    });
    it("refuses a path that resolves outside the root even when it looks clean", async () => {
      // A sibling folder that shares the root's name as a prefix.
      const sibling = new LocalDiskStore(root);
      await mkdir(`${root}-evil`, { recursive: true });
      await writeFile(`${root}-evil/a.jpg`, "x");
      await expect(sibling.get("../files-evil/a.jpg")).rejects.toBeInstanceOf(BadFilePath);
    });
  });

  it("creates the root on first write", async () => {
    await expect(stat(root)).rejects.toThrow();
    await store.put(receiptPath(SHOP, FILE, "jpg"), bytes(1), "image/jpeg");
    expect((await stat(root)).isDirectory()).toBe(true);
  });
});

describe("the store and its folder", () => {
  it("keeps files in a folder next to the database folder by default", () => {
    expect(loadConfig({ NODE_ENV: "test", BB_DATA_DIR: "/srv/bb/db" }).filesDir).toBe(
      "/srv/bb/files",
    );
    expect(loadConfig({ NODE_ENV: "test" }).filesDir).toBe(path.join(".data", "files"));
  });
  it("takes BB_FILES_DIR when set", () => {
    expect(loadConfig({ NODE_ENV: "test", BB_FILES_DIR: "/srv/receipts" }).filesDir).toBe(
      "/srv/receipts",
    );
  });
  it("getFileStore gives one store and tests can swap it", () => {
    const fake = new LocalDiskStore(root);
    setFileStoreForTests(fake);
    expect(getFileStore()).toBe(fake);
  });
});

describe("sniffImage", () => {
  const jpeg = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46);
  const png = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d);
  const webp = new TextEncoder().encode("RIFF\u0024\u0000\u0000\u0000WEBPVP8 ");
  it("knows a JPEG, a PNG and a WebP by their first bytes", () => {
    expect(sniffImage(jpeg)).toEqual({ contentType: "image/jpeg", ext: "jpg" });
    expect(sniffImage(png)).toEqual({ contentType: "image/png", ext: "png" });
    expect(sniffImage(webp)).toEqual({ contentType: "image/webp", ext: "webp" });
  });
  it("refuses a PDF, an SVG, plain text and an empty file", () => {
    expect(sniffImage(new TextEncoder().encode("%PDF-1.7\n"))).toBeNull();
    expect(
      sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    ).toBeNull();
    expect(sniffImage(new TextEncoder().encode("<?xml version='1.0'?><svg/>"))).toBeNull();
    expect(sniffImage(new TextEncoder().encode("hello"))).toBeNull();
    expect(sniffImage(new Uint8Array(0))).toBeNull();
  });
  it("refuses headers that are cut short or only look alike", () => {
    expect(sniffImage(bytes(0xff, 0xd8))).toBeNull();
    expect(sniffImage(png.slice(0, 7))).toBeNull();
    expect(sniffImage(new TextEncoder().encode("RIFF\0\0\0\0WAVE"))).toBeNull(); // a WAV, not WebP
    expect(sniffImage(new TextEncoder().encode("RIFF\0\0\0\0WEB"))).toBeNull();
  });
  it("looks only at the bytes, so a lying name or type changes nothing", () => {
    // An SVG named receipt.jpg stays refused; a PNG named receipt.pdf is still a PNG.
    expect(sniffImage(new TextEncoder().encode("<svg/>"))).toBeNull();
    expect(sniffImage(png)?.ext).toBe("png");
  });
  it("sets the size limit at 8 MB", () => {
    expect(MAX_RECEIPT_BYTES).toBe(8 * 1024 * 1024);
  });
});
