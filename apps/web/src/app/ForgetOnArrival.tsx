"use client";

import { useEffect } from "react";
import { forgetThisPerson } from "@/lib/offline/kept-sync";

/**
 * Put on a page only a signed-out person can see (the sign-in page, the
 * goodbye page). The phone then forgets who was signed in and their job list,
 * so the timer page never shows one person's jobs to the next. This also
 * covers a session that ended without pressing Sign out. It shows nothing.
 */
export function ForgetOnArrival() {
  useEffect(() => {
    void forgetThisPerson();
  }, []);
  return null;
}
