import { apiGet, apiPost } from "@/lib/api-client";
import { OTHER_PERSON } from "@/lib/written-by";
import { keepableJobs } from "./kept-jobs";
import { flush } from "./outbox";
import { forgetWorkerCopies } from "./register-worker";
import { deletePersonData, forgetProfile, getProfile, listItems, saveProfile } from "./store";

/**
 * Keeps, on this phone, who is signed in and the jobs that can take time, so
 * the /timer page can offer them with no signal. Every function here is safe to
 * call and never throws: when the phone will not let us save, the timer page
 * simply has less to show.
 */

export type RefreshOutcome = "saved" | "signed_out" | "other_person" | "no_signal" | "failed";

/**
 * With signal: reads the job list and saves it for this person. The request
 * says who it is for, so the answer is this person's list or a refusal, never
 * someone else's list. It is also how a page learns, in one step, that this
 * person is the one signed in ("saved").
 *
 * - 401: nobody is signed in. The kept profile is forgotten ("signed_out").
 * - Someone else is signed in (409 `other_person`), or this person has no shop
 *   now (409 `no_shop`): this person's profile is forgotten, and only theirs
 *   ("other_person"). Their waiting entries and timer stay on the phone.
 */
export async function refreshKeptJobs(person: {
  userId: string;
  shopId: string;
  email: string;
}): Promise<RefreshOutcome> {
  const res = await apiGet<unknown>("/api/v1/jobs", {
    writtenBy: { userId: person.userId, shopId: person.shopId },
  });
  if (!res.ok) {
    if (res.status === 401) {
      await forgetProfile().catch(() => {});
      return "signed_out";
    }
    if (res.status === 409 && (res.error.code === OTHER_PERSON || res.error.code === "no_shop")) {
      await forgetProfile({ userId: person.userId, shopId: person.shopId }).catch(() => {});
      return "other_person";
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

export type SignOutResult =
  | { ok: true }
  | {
      ok: false;
      message: string;
      /** Set when entries are still waiting to send and the person has not chosen what to do. */
      waiting?: number;
    };

/**
 * Signing out. Entries still waiting to send are never dropped by surprise:
 *
 * - With nothing waiting (after one best effort send): ends the session, then
 *   forgets the person, the kept jobs and the worker's kept copies.
 * - With entries waiting and no choice made: does nothing and answers
 *   `{ ok: false, waiting: n }` so the screen can ask.
 * - `deleteWaiting: true` (the person chose "sign out and delete them"): skips
 *   sending, ends the session, and only when that worked deletes this person's
 *   waiting entries and running timer as well.
 *
 * A failed sign-out forgets nothing.
 *
 * `person` is who is signed out (the signed-in screens pass the session's own
 * ids). It always wins over the profile kept on the phone, which can still be
 * an earlier person's: their entries are never sent or deleted here. The kept
 * profile is used only when no person is given.
 */
export async function signOutAndForget(
  options: { deleteWaiting?: boolean; person?: { userId: string; shopId: string } } = {},
): Promise<SignOutResult> {
  let person = options.person ?? null;
  let waiting = 0;
  try {
    const kept = person ? null : await getProfile();
    if (kept) person = { userId: kept.userId, shopId: kept.shopId };
    if (person && !options.deleteWaiting) {
      await flush(person);
      waiting = (await listItems(person)).filter((i) => i.state === "waiting").length;
    }
  } catch {
    // Nothing to send, or the phone would not let us look. Signing out goes on.
  }
  if (waiting > 0) {
    return {
      ok: false,
      waiting,
      message: "Some of your time has not been sent yet.",
    };
  }
  const result = await apiPost("/api/v1/auth/sign-out");
  if (!result.ok) return { ok: false, message: result.error.message };
  if (options.deleteWaiting && person) await deletePersonData(person).catch(() => {});
  await forgetProfile().catch(() => {});
  await forgetWorkerCopies();
  return { ok: true };
}

/** For a screen that finds the person is no longer signed in. */
export async function forgetThisPerson(): Promise<void> {
  await forgetProfile().catch(() => {});
}
