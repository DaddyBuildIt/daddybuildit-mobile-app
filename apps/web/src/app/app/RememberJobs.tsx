"use client";

import { useEffect } from "react";
import { registerTimerWorker } from "@/lib/offline/register-worker";
import { startKeptRefresh } from "@/lib/offline/kept-refresh";
import { refreshKeptJobs } from "@/lib/offline/kept-sync";

/**
 * Mounted once in the signed-in layout. It shows nothing. With signal it saves,
 * on this phone, who is signed in and the short list of jobs that can take
 * time (so the /timer page can offer them with no signal), and it starts the
 * service worker. It runs when the app opens, when the signal returns, when
 * the app comes back to the front, right after a job is started or changes
 * state, and every few minutes while the app is open and in front
 * (`kept-refresh.ts` holds the rules).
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
  useEffect(
    () =>
      startKeptRefresh(async (reason) => {
        // The worker only needs asking when the app opens, returns or has signal back.
        if (reason !== "changed" && reason !== "tick") {
          void registerTimerWorker({ force: reason === "online" });
        }
        await refreshKeptJobs({ userId, shopId, email });
      }),
    [userId, shopId, email],
  );
  return null;
}
