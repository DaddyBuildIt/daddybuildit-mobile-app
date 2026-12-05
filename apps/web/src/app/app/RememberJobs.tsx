"use client";

import { useEffect } from "react";
import { registerTimerWorker } from "@/lib/offline/register-worker";
import { refreshKeptJobs } from "@/lib/offline/kept-sync";

/** Not more often than this when the page comes back to the front. */
const MIN_GAP_MS = 30_000;

/**
 * Mounted once in the signed-in layout. It shows nothing. With signal it saves,
 * on this phone, who is signed in and the short list of jobs that can take
 * time (so the /timer page can offer them with no signal), and it starts the
 * service worker. It runs when the app opens, when the signal returns and when
 * the app comes back to the front.
 */
export function RememberJobs({
  userId,
  shopId,
  email,
}: {
  userId: string;
  shopId: string;
  email: string;
}) {
  useEffect(() => {
    let last = 0;
    const remember = (force: boolean) => {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      const now = Date.now();
      if (!force && now - last < MIN_GAP_MS) return;
      last = now;
      void refreshKeptJobs({ userId, shopId, email });
      void registerTimerWorker({ force });
    };
    const onOnline = () => remember(true);
    const onVisible = () => {
      if (document.visibilityState === "visible") remember(false);
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    remember(false);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [userId, shopId, email]);
  return null;
}
