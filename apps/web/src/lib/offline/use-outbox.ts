"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { onOutboxChange } from "./changes";
import { flush as flushOutbox } from "./outbox";
import { BUSY_RETRY_MS, nextDelayMs, type OutboxItem } from "./outbox-logic";
import { listItems, OfflineStoreUnavailable, removeItem } from "./store";

export interface UseOutbox {
  /** Entries saved on this phone that have not been sent yet. */
  waiting: number;
  /** Entries the server would not take, with its reason. */
  refused: OutboxItem[];
  online: boolean;
  sending: boolean;
  /** False when this phone would not let us save. */
  storeAvailable: boolean;
  /**
   * The last send stopped because someone else is signed in now (409
   * `other_person`). Nothing was sent or changed; the entries wait for their owner.
   */
  otherPerson: boolean;
  flushNow: () => Promise<void>;
  dismissRefused: (id: string) => Promise<void>;
}

const isOnline = () => typeof navigator === "undefined" || navigator.onLine !== false;

/**
 * For screens: how much is waiting, and the work of sending it. Sends when the
 * screen opens, when the signal returns, when the page comes back to the front,
 * after something is saved, and on a backoff timer while entries wait.
 *
 * `canSend: false` (the /timer page, until it knows who is signed in) sends
 * nothing at all, not even on `flushNow`; it only counts what waits. Turning it
 * to true sends at once.
 */
export function useOutbox({
  userId,
  shopId,
  canSend = true,
}: {
  userId: string;
  shopId: string;
  canSend?: boolean;
}): UseOutbox {
  const [waiting, setWaiting] = useState(0);
  const [refused, setRefused] = useState<OutboxItem[]>([]);
  const [online, setOnline] = useState(true);
  const [sending, setSending] = useState(false);
  const [storeAvailable, setStoreAvailable] = useState(true);
  const [otherPerson, setOtherPerson] = useState(false);
  const alive = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushRef = useRef<(manual: boolean) => Promise<void>>(async () => {});

  const refresh = useCallback(async () => {
    try {
      const items = await listItems({ userId, shopId });
      if (!alive.current) return items;
      setStoreAvailable(true);
      setWaiting(items.filter((i) => i.state === "waiting").length);
      setRefused(items.filter((i) => i.state === "refused"));
      return items;
    } catch (error) {
      if (alive.current && error instanceof OfflineStoreUnavailable) setStoreAvailable(false);
      return null;
    }
  }, [userId, shopId]);

  useEffect(() => {
    alive.current = true;
    let running = false;
    let again = false;

    const clearTimer = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };

    const run = async (manual: boolean) => {
      if (!alive.current) return;
      if (running) {
        // Something new arrived while sending: go round once more when this one ends.
        again = true;
        return;
      }
      if (!canSend || (!manual && !isOnline())) {
        await refresh();
        return;
      }
      running = true;
      clearTimer();
      setSending(true);
      let tryAgain = false;
      try {
        const result = await flushOutbox({ userId, shopId });
        const items = await refresh();
        if (alive.current) setOtherPerson(result.stoppedBecause === "other_person");
        // "busy" means another page held the sending turn and may have read its list
        // before our entry was saved. It sent nothing for us, so look again soon.
        const busyWithWaiting =
          result.stoppedBecause === "busy" && (items ?? []).some((i) => i.state === "waiting");
        // Signed out, or someone else signed in: sending again changes nothing until that does.
        const stopped =
          result.stoppedBecause === "signed_out" || result.stoppedBecause === "other_person";
        tryAgain = (result.kept > 0 && !stopped) || busyWithWaiting;
        if (tryAgain && alive.current) {
          if (busyWithWaiting) {
            timer.current = setTimeout(() => void run(false), BUSY_RETRY_MS);
          } else {
            const attempts = Math.max(
              0,
              ...(items ?? []).filter((i) => i.state === "waiting").map((i) => i.attempts),
            );
            timer.current = setTimeout(() => void run(false), nextDelayMs(attempts));
          }
        }
      } catch (error) {
        if (alive.current && error instanceof OfflineStoreUnavailable) setStoreAvailable(false);
      } finally {
        running = false;
        if (alive.current) setSending(false);
        if (again && alive.current) {
          again = false;
          void run(false);
        }
      }
    };
    flushRef.current = run;

    const onOnline = () => {
      setOnline(true);
      void run(false);
    };
    const onOffline = () => setOnline(false);
    const onVisible = () => {
      if (document.visibilityState === "visible") void run(false);
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);
    const stopListening = onOutboxChange((kind) => {
      if (kind === "added") void run(false);
      else void refresh();
    });

    // Reading the phone's storage and the connection is the work of this effect.
    void Promise.resolve().then(() => {
      if (!alive.current) return;
      setOnline(isOnline());
      void run(false);
    });

    return () => {
      alive.current = false;
      clearTimer();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
      stopListening();
    };
  }, [userId, shopId, canSend, refresh]);

  const flushNow = useCallback(() => flushRef.current(true), []);

  const dismissRefused = useCallback(
    async (id: string) => {
      try {
        await removeItem(id);
      } catch (error) {
        if (error instanceof OfflineStoreUnavailable) setStoreAvailable(false);
      }
      await refresh();
    },
    [refresh],
  );

  return {
    waiting,
    refused,
    online,
    sending,
    storeAvailable,
    otherPerson,
    flushNow,
    dismissRefused,
  };
}
