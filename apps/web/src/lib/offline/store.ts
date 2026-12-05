import { notifyOutboxChanged } from "./changes";
import type { OutboxItem } from "./outbox-logic";

/**
 * The phone's own storage for the outbox and the running timer (IndexedDB).
 * Every function fails the same way when the phone will not let us save:
 * it rejects with OfflineStoreUnavailable. Never localStorage.
 */

export const DB_NAME = "benchbook-offline";
export const DB_VERSION = 2;
const OUTBOX = "outbox";
const TIMERS = "timers";
const PROFILE = "profile";
const PROFILE_KEY = "me";

export const STORE_UNAVAILABLE_MESSAGE =
  "This phone would not let us save. Stay on this screen until it sends.";

export class OfflineStoreUnavailable extends Error {
  constructor(options?: { cause?: unknown }) {
    super(STORE_UNAVAILABLE_MESSAGE, options);
    this.name = "OfflineStoreUnavailable";
  }
}

export interface StoredTimer {
  userId: string;
  shopId: string;
  jobId: string;
  stage: string;
  startedAt: number;
  clientId: string;
}

type TimerRow = StoredTimer & { key: string };

export const timerKey = (userId: string, shopId: string) => `${userId}:${shopId}`;

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (opening) return opening;
  const attempt = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      if (typeof indexedDB === "undefined" || !indexedDB) throw new Error("no IndexedDB");
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(OUTBOX)) {
          const outbox = db.createObjectStore(OUTBOX, { keyPath: "id" });
          outbox.createIndex("createdAt", "createdAt");
        }
        if (!db.objectStoreNames.contains(TIMERS)) {
          db.createObjectStore(TIMERS, { keyPath: "key" });
        }
        // Added in version 2: who is signed in on this phone, and the jobs they can time.
        if (!db.objectStoreNames.contains(PROFILE)) {
          db.createObjectStore(PROFILE, { keyPath: "key" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        // If another tab upgrades or the browser closes it, open again next time.
        db.onclose = () => {
          opening = null;
        };
        db.onversionchange = () => {
          db.close();
          opening = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error ?? new Error("open failed"));
      request.onblocked = () => reject(new Error("open blocked"));
    } catch (error) {
      reject(error);
    }
  });
  opening = attempt;
  attempt.catch(() => {
    if (opening === attempt) opening = null;
  });
  return attempt;
}

/** Tests only: forget the open connection, so the next call opens afresh. */
export async function closeStoreForTests(): Promise<void> {
  const current = opening;
  opening = null;
  if (current) {
    try {
      (await current).close();
    } catch {
      // Nothing to close.
    }
  }
}

function asUnavailable(error: unknown): OfflineStoreUnavailable {
  return error instanceof OfflineStoreUnavailable
    ? error
    : new OfflineStoreUnavailable({ cause: error });
}

/**
 * Runs `work` inside one transaction over the named stores. `work` starts
 * requests and may call `done(value)` once; the promise settles when the
 * transaction has committed (or fails, and nothing was written).
 */
async function inTransaction<T>(
  stores: string[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction, done: (value: T) => void) => void,
): Promise<T> {
  try {
    const db = await open();
    return await new Promise<T>((resolve, reject) => {
      let result: T;
      let tx: IDBTransaction;
      try {
        tx = db.transaction(stores, mode);
      } catch (error) {
        reject(error);
        return;
      }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? new Error("transaction failed"));
      tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"));
      try {
        work(tx, (value) => {
          result = value;
        });
      } catch (error) {
        try {
          tx.abort();
        } catch {
          // Already finished.
        }
        reject(error);
      }
    });
  } catch (error) {
    throw asUnavailable(error);
  }
}

const request = <R>(req: IDBRequest<R>, onValue: (value: R) => void) => {
  req.onsuccess = () => onValue(req.result);
};

export async function addItem(item: OutboxItem): Promise<void> {
  await inTransaction<void>([OUTBOX], "readwrite", (tx) => {
    tx.objectStore(OUTBOX).add(item);
  });
  notifyOutboxChanged("added");
}

/** This person's items in this shop, oldest first. */
export async function listItems(scope: { userId: string; shopId: string }): Promise<OutboxItem[]> {
  const all = await inTransaction<OutboxItem[]>([OUTBOX], "readonly", (tx, done) => {
    request(tx.objectStore(OUTBOX).index("createdAt").getAll(), (rows) =>
      done(rows as OutboxItem[]),
    );
  });
  return all.filter((i) => i.userId === scope.userId && i.shopId === scope.shopId);
}

/** Replaces an item that is still there. If it was removed meanwhile, it stays removed. */
export async function updateItem(item: OutboxItem): Promise<void> {
  await inTransaction<void>([OUTBOX], "readwrite", (tx) => {
    const store = tx.objectStore(OUTBOX);
    request(store.count(item.id), (n) => {
      if (n > 0) store.put(item);
    });
  });
  notifyOutboxChanged();
}

export async function removeItem(id: string): Promise<void> {
  await inTransaction<void>([OUTBOX], "readwrite", (tx) => {
    tx.objectStore(OUTBOX).delete(id);
  });
  notifyOutboxChanged();
}

export async function getTimer(userId: string, shopId: string): Promise<StoredTimer | null> {
  const row = await inTransaction<TimerRow | null>([TIMERS], "readonly", (tx, done) => {
    request(tx.objectStore(TIMERS).get(timerKey(userId, shopId)), (r) =>
      done((r as TimerRow | undefined) ?? null),
    );
  });
  if (!row) return null;
  const { key: _key, ...timer } = row;
  void _key;
  return timer;
}

/**
 * Saves the running timer. Without `replace`, it does nothing and answers
 * false when a timer is already running for this person and shop.
 */
export async function setTimer(
  timer: StoredTimer,
  options: { replace?: boolean } = {},
): Promise<boolean> {
  const key = timerKey(timer.userId, timer.shopId);
  const saved = await inTransaction<boolean>([TIMERS], "readwrite", (tx, done) => {
    const store = tx.objectStore(TIMERS);
    request(store.count(key), (n) => {
      if (n > 0 && !options.replace) {
        done(false);
        return;
      }
      store.put({ ...timer, key } satisfies TimerRow);
      done(true);
    });
  });
  if (saved) notifyOutboxChanged();
  return saved;
}

export async function clearTimer(userId: string, shopId: string): Promise<void> {
  await inTransaction<void>([TIMERS], "readwrite", (tx) => {
    tx.objectStore(TIMERS).delete(timerKey(userId, shopId));
  });
  notifyOutboxChanged();
}

/**
 * Stops the timer: reads it, builds the outbox item from it, adds the item and
 * clears the timer, all in ONE transaction. Either both happen or neither, so a
 * crash can neither lose the time nor log it twice. Answers null when no timer runs.
 */
export async function stopTimerAtomically(
  userId: string,
  shopId: string,
  makeItem: (timer: StoredTimer) => OutboxItem,
): Promise<{ timer: StoredTimer; item: OutboxItem } | null> {
  const key = timerKey(userId, shopId);
  const out = await inTransaction<{ timer: StoredTimer; item: OutboxItem } | null>(
    [TIMERS, OUTBOX],
    "readwrite",
    (tx, done) => {
      request(tx.objectStore(TIMERS).get(key), (row) => {
        if (!row) {
          done(null);
          return;
        }
        const { key: _key, ...timer } = row as TimerRow;
        void _key;
        try {
          const item = makeItem(timer);
          tx.objectStore(OUTBOX).add(item);
          tx.objectStore(TIMERS).delete(key);
          done({ timer, item });
        } catch {
          // Nothing is written: the abort rejects the whole call.
          tx.abort();
        }
      });
    },
  );
  if (out) notifyOutboxChanged("added");
  return out;
}

// ---------------------------------------------------------------------------
// Who this phone belongs to, and the jobs they can time (for the /timer page)
// ---------------------------------------------------------------------------

/** One job the timer page offers. Nothing but what is needed to start a timer. */
export interface KeptJob {
  id: string;
  title: string;
  stages: string[];
}

/**
 * The one signed-in person this phone remembers for the timer page. There is
 * only ever one row: saving a different person replaces it, and signing out
 * removes it. The outbox and the timer are already kept per person and shop.
 */
export interface KeptProfile {
  userId: string;
  shopId: string;
  /** Only to tell, with signal, that the person signed in now is this one. */
  email: string;
  jobs: KeptJob[];
  savedAt: number;
}

export async function getProfile(): Promise<KeptProfile | null> {
  const row = await inTransaction<(KeptProfile & { key: string }) | null>(
    [PROFILE],
    "readonly",
    (tx, done) => {
      request(tx.objectStore(PROFILE).get(PROFILE_KEY), (r) =>
        done((r as (KeptProfile & { key: string }) | undefined) ?? null),
      );
    },
  );
  if (!row) return null;
  const { key: _key, ...profile } = row;
  void _key;
  return profile;
}

export async function saveProfile(profile: KeptProfile): Promise<void> {
  await inTransaction<void>([PROFILE], "readwrite", (tx) => {
    tx.objectStore(PROFILE).put({ ...profile, key: PROFILE_KEY });
  });
  notifyOutboxChanged();
}

/**
 * Sign-out: the phone forgets who it was and the job list. Waiting entries
 * stay, under their owner's id. With `only`, the row is removed only if it is
 * that person's in that shop (a page that learns its person is no longer
 * signed in must not remove the next person's row).
 */
export async function forgetProfile(only?: { userId: string; shopId: string }): Promise<void> {
  await inTransaction<void>([PROFILE], "readwrite", (tx) => {
    const store = tx.objectStore(PROFILE);
    if (!only) {
      store.delete(PROFILE_KEY);
      return;
    }
    request(store.get(PROFILE_KEY), (row) => {
      const kept = row as KeptProfile | undefined;
      if (kept && kept.userId === only.userId && kept.shopId === only.shopId) {
        store.delete(PROFILE_KEY);
      }
    });
  });
  notifyOutboxChanged();
}

/**
 * Sign-out with "delete them from this phone": removes this person's outbox
 * items (waiting and refused), their running timer and the kept profile, in one
 * transaction. Other people's items are left alone. If the phone has no kept
 * profile or it is another person's, only this person's rows go.
 */
export async function deletePersonData(scope: { userId: string; shopId: string }): Promise<void> {
  await inTransaction<void>([OUTBOX, TIMERS, PROFILE], "readwrite", (tx) => {
    const outbox = tx.objectStore(OUTBOX);
    request(outbox.getAll(), (rows) => {
      for (const row of rows as OutboxItem[]) {
        if (row.userId === scope.userId && row.shopId === scope.shopId) outbox.delete(row.id);
      }
    });
    tx.objectStore(TIMERS).delete(timerKey(scope.userId, scope.shopId));
    tx.objectStore(PROFILE).delete(PROFILE_KEY);
  });
  notifyOutboxChanged();
}
