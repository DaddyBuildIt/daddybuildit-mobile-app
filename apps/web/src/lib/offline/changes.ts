/**
 * A tiny in-page signal: "the outbox or the timer changed". Hooks listen; the
 * store calls it. "added" means a new item was queued, which is the cue to send.
 */

export type ChangeKind = "added" | "other";
type Listener = (kind: ChangeKind) => void;
const listeners = new Set<Listener>();

export function onOutboxChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyOutboxChanged(kind: ChangeKind = "other"): void {
  for (const listener of [...listeners]) {
    try {
      listener(kind);
    } catch {
      // One bad listener must not stop the others.
    }
  }
}
