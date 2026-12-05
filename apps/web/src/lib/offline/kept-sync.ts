import { apiGet, apiPost } from "@/lib/api-client";
import { keepableJobs } from "./kept-jobs";
import { flush } from "./outbox";
import { forgetProfile, getProfile, saveProfile } from "./store";

/**
 * Keeps, on this phone, who is signed in and the jobs that can take time, so
 * the /timer page can offer them with no signal. Every function here is safe to
 * call and never throws: when the phone will not let us save, the timer page
 * simply has less to show.
 */

export type RefreshOutcome = "saved" | "signed_out" | "no_signal" | "failed";

/** With signal: reads the job list and saves it for this person. A sign-out answer forgets everything. */
export async function refreshKeptJobs(person: {
  userId: string;
  shopId: string;
  email: string;
}): Promise<RefreshOutcome> {
  const res = await apiGet<unknown>("/api/v1/jobs");
  if (!res.ok) {
    if (res.status === 401) {
      await forgetProfile().catch(() => {});
      return "signed_out";
    }
    return res.status === 0 ? "no_signal" : "failed";
  }
  try {
    await saveProfile({ ...person, jobs: keepableJobs(res.data), savedAt: Date.now() });
    return "saved";
  } catch {
    return "failed";
  }
}

/**
 * Signing out: send what is waiting if there is signal (best effort), end the
 * session, and only when that worked forget the person and their jobs.
 */
export async function signOutAndForget(): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const kept = await getProfile();
    if (kept) await flush({ userId: kept.userId, shopId: kept.shopId });
  } catch {
    // Nothing to send, or the phone would not let us look. Signing out goes on.
  }
  const result = await apiPost("/api/v1/auth/sign-out");
  if (!result.ok) return { ok: false, message: result.error.message };
  await forgetProfile().catch(() => {});
  return { ok: true };
}

/** For a screen that finds the person is no longer signed in. */
export async function forgetThisPerson(): Promise<void> {
  await forgetProfile().catch(() => {});
}
