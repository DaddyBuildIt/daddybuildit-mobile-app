// The only file that touches window.claude. Everything else gets plain objects.
import { createDbRemote, withTimeout, type Remote } from "./sync";

export async function findRemote(win: Window = window, timeoutMs = 10000): Promise<Remote | null> {
  const claude = win.claude;
  if (!claude || typeof claude.use !== "function") return null;
  try {
    const db = await withTimeout(claude.use("db"), timeoutMs);
    if (!db) return null;
    const user = await withTimeout(claude.use("user"), timeoutMs);
    if (!user) return null;
    const id = await withTimeout(user.id(), timeoutMs);
    if (!id) return null;
    return createDbRemote(db, id);
  } catch {
    return null;
  }
}

/** The "save a file" helper, or null when this view cannot offer it. */
export async function findDownloads(win: Window = window): Promise<BBDownloads | null> {
  const claude = win.claude;
  if (!claude || typeof claude.use !== "function") return null;
  try {
    return await withTimeout(claude.use("downloads"), 3000);
  } catch {
    return null;
  }
}
