// Local first. The app works from memory and local storage. When the platform's
// database answers, the same data is mirrored under data/users/<id>/... and
// anything not yet saved is sent. The newest updatedAt wins per document, and
// deletions are remembered so a deleted quote is not brought back.
import type { DocKey } from "./types";
import type { Store } from "./store";
import { parseJob, parseMisc, parseQuote, parseShop } from "./validate";
import { isRecord } from "./util";

export interface Remote {
  /** Every document we know about, keyed "shop", "misc", "q:<id>", "j:<id>". */
  readAll(): Promise<Record<DocKey, Record<string, unknown>>>;
  write(key: DocKey, data: Record<string, unknown>): Promise<void>;
  remove(key: DocKey): Promise<void>;
}

const clean = (v: unknown): Record<string, unknown> =>
  JSON.parse(JSON.stringify(v)) as Record<string, unknown>;

/** Where each document lives. data/users/<id> is a collection, <id>/shop a document. */
export function pathFor(uid: string, key: DocKey): string {
  const base = `data/users/${uid}/shop`;
  if (key === "shop") return base;
  if (key === "misc") return `${base}/misc/main`;
  if (key.startsWith("q:")) return `${base}/quotes/${key.slice(2)}`;
  if (key.startsWith("j:")) return `${base}/jobs/${key.slice(2)}`;
  throw new Error("unknown document");
}

export function createDbRemote(db: BBDb, uid: string): Remote {
  return {
    async readAll() {
      const base = `data/users/${uid}/shop`;
      const [shop, misc, quotes, jobs] = await Promise.all([
        db.doc(pathFor(uid, "shop")).get(),
        db.doc(pathFor(uid, "misc")).get(),
        db.collection(`${base}/quotes`).get(),
        db.collection(`${base}/jobs`).get(),
      ]);
      const out: Record<DocKey, Record<string, unknown>> = {};
      if (shop.exists) out["shop"] = clean(shop.data());
      if (misc.exists) out["misc"] = clean(misc.data());
      for (const d of quotes.docs) if (d.exists) out[`q:${d.id}`] = clean(d.data());
      for (const d of jobs.docs) if (d.exists) out[`j:${d.id}`] = clean(d.data());
      return out;
    },
    async write(key, data) {
      await db.doc(pathFor(uid, key)).set(clean(data));
    },
    async remove(key) {
      await db.doc(pathFor(uid, key)).delete();
    },
  };
}

export type SaveState = "local" | "saving" | "saved";

export interface SyncOptions {
  /** Wait this long after a change before sending (a burst of typing is one write). */
  debounceMs?: number;
  /** Wait this long before trying again after a failed write. */
  retryMs?: number;
  /** Give up on a read that takes longer than this. */
  readTimeoutMs?: number;
}

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export class Syncer {
  remote: Remote | null = null;
  private flushing: Promise<void> | null = null;
  private again = false;
  private failed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<(s: SaveState) => void>();
  private opts: Required<SyncOptions>;
  private unsub: () => void;

  constructor(
    private store: Store,
    opts: SyncOptions = {},
  ) {
    this.opts = {
      debounceMs: opts.debounceMs ?? 700,
      retryMs: opts.retryMs ?? 20000,
      readTimeoutMs: opts.readTimeoutMs ?? 10000,
    };
    this.unsub = store.subscribe((e) => {
      if (e.source !== "remote") this.schedule(this.opts.debounceMs);
    });
  }

  dispose() {
    this.unsub();
    if (this.timer) clearTimeout(this.timer);
  }

  get state(): SaveState {
    if (!this.remote) return "local";
    if (this.flushing || Object.keys(this.store.pending).length > 0) return "saving";
    return "saved";
  }

  onState(fn: (s: SaveState) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  private notify() {
    for (const fn of this.listeners) fn(this.state);
  }

  private schedule(ms: number) {
    this.notify();
    if (!this.remote) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, ms);
  }

  /** The database answered: merge what is there with what is here, then send the rest. */
  async attach(remote: Remote): Promise<void> {
    this.remote = remote;
    this.notify();
    try {
      const docs = await withTimeout(remote.readAll(), this.opts.readTimeoutMs);
      this.reconcile(docs);
    } catch {
      this.failed = true;
      this.schedule(this.opts.retryMs);
      return;
    }
    await this.flush();
  }

  /** Merge database documents into the local state. Newest updatedAt wins. */
  reconcile(docs: Record<DocKey, Record<string, unknown>>) {
    const store = this.store;
    const s = store.state;
    const epoch = new Date(0).toISOString();
    let changed = false;

    // The shop document also carries the list of deletions.
    const remoteShop = docs["shop"];
    if (remoteShop) {
      try {
        const rshop = parseShop(remoteShop.shop);
        const rdel: Record<string, string> = {};
        if (isRecord(remoteShop.deleted)) {
          for (const [k, t] of Object.entries(remoteShop.deleted)) {
            if (/^[qj]:[a-z][a-z0-9]+$/.test(k) && typeof t === "string") rdel[k] = t;
          }
        }
        for (const [k, t] of Object.entries(rdel)) {
          if (!s.deleted[k] || s.deleted[k] < t) {
            s.deleted[k] = t;
            changed = true;
          }
        }
        if (rshop.updatedAt > s.shop.updatedAt) {
          s.shop = rshop;
          changed = true;
        } else if (rshop.updatedAt < s.shop.updatedAt) {
          store.pending["shop"] = "set";
        }
        if (Object.entries(s.deleted).some(([k, t]) => !rdel[k] || rdel[k] < t)) {
          store.pending["shop"] = "set";
        }
      } catch {
        store.pending["shop"] = "set";
      }
    } else if (s.shop.updatedAt > epoch || Object.keys(s.deleted).length > 0) {
      store.pending["shop"] = "set";
    }

    const remoteMisc = docs["misc"];
    if (remoteMisc) {
      try {
        const rm = parseMisc(remoteMisc);
        if (rm.updatedAt > s.misc.updatedAt) {
          s.misc = rm;
          changed = true;
        } else if (rm.updatedAt < s.misc.updatedAt) {
          store.pending["misc"] = "set";
        }
      } catch {
        store.pending["misc"] = "set";
      }
    } else if (s.misc.updatedAt > epoch) {
      store.pending["misc"] = "set";
    }

    // Deletions, from either side.
    for (const [key, t] of Object.entries({ ...s.deleted })) {
      const id = key.slice(2);
      const isQuote = key.startsWith("q:");
      const local = isQuote ? s.quotes[id] : s.jobs[id];
      const remoteDoc = docs[key];
      const remoteStamp =
        remoteDoc && typeof remoteDoc.updatedAt === "string" ? remoteDoc.updatedAt : undefined;
      if (local && local.updatedAt > t) {
        // Edited after it was deleted: keep it.
        delete s.deleted[key];
        store.pending[key] = "set";
        store.pending["shop"] = "set";
        continue;
      }
      if (local) {
        if (isQuote) delete s.quotes[id];
        else delete s.jobs[id];
        changed = true;
      }
      if (remoteStamp && remoteStamp > t) {
        delete s.deleted[key];
        store.pending["shop"] = "set";
      } else if (remoteDoc) {
        store.pending[key] = "delete";
      }
    }

    // Quotes and jobs.
    for (const [key, raw] of Object.entries(docs)) {
      if (key === "shop" || key === "misc") continue;
      if (s.deleted[key]) continue;
      const id = key.slice(2);
      const isQuote = key.startsWith("q:");
      try {
        if (isQuote) {
          const r = parseQuote(raw);
          const local = s.quotes[id];
          if (!local || r.updatedAt > local.updatedAt) {
            s.quotes[id] = r;
            changed = true;
          } else if (local.updatedAt > r.updatedAt) store.pending[key] = "set";
        } else {
          const r = parseJob(raw);
          const local = s.jobs[id];
          if (!local || r.updatedAt > local.updatedAt) {
            s.jobs[id] = r;
            changed = true;
          } else if (local.updatedAt > r.updatedAt) store.pending[key] = "set";
        }
      } catch {
        if (isQuote ? s.quotes[id] : s.jobs[id]) store.pending[key] = "set";
      }
    }
    for (const id of Object.keys(s.quotes)) {
      if (!docs[`q:${id}`] && !s.deleted[`q:${id}`]) store.pending[`q:${id}`] = "set";
    }
    for (const id of Object.keys(s.jobs)) {
      if (!docs[`j:${id}`] && !s.deleted[`j:${id}`]) store.pending[`j:${id}`] = "set";
    }

    store.persist();
    if (changed) store.emit({ source: "remote", keys: [] });
    this.notify();
  }

  /** Send everything on the not-yet-saved list, one document at a time. */
  flush(): Promise<void> {
    const remote = this.remote;
    if (!remote) return Promise.resolve();
    if (this.flushing) {
      this.again = true;
      return this.flushing;
    }
    const store = this.store;
    this.flushing = (async () => {
      this.failed = false;
      do {
        this.again = false;
        for (const key of Object.keys(store.pending)) {
          const op = store.pending[key];
          if (!op) continue;
          try {
            if (op === "delete") {
              await remote.remove(key);
              store.settle(key, "delete", undefined);
            } else {
              const doc = store.docFor(key);
              if (!doc) {
                delete store.pending[key];
                continue;
              }
              const stamp = store.docStamp(key);
              await remote.write(key, clean(doc));
              store.settle(key, "set", stamp);
            }
          } catch {
            this.failed = true;
            break;
          }
        }
      } while (this.again && !this.failed);
    })().finally(() => {
      this.flushing = null;
      if (this.failed && Object.keys(store.pending).length > 0) this.schedule(this.opts.retryMs);
      this.notify();
    });
    this.notify();
    return this.flushing;
  }
}
