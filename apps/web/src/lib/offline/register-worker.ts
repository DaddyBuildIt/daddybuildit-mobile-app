/**
 * Registers the service worker (public/sw.js). Called from exactly two places:
 * the signed-in app (RememberJobs) and the /timer page. Never from the
 * customer's quote page. It never throws: with no worker support, the app
 * works as it always did.
 */

export const WORKER_URL = "/sw.js";

/** The start of every cache name the worker makes (see public/sw.js). */
export const CACHE_PREFIX = "benchbook-timer-";

/** Starts the worker and asks it to refresh what it keeps. `force` is for "the signal just came back". */
export async function registerTimerWorker(options: { force?: boolean } = {}): Promise<void> {
  try {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const registration = await navigator.serviceWorker.register(WORKER_URL, { scope: "/" });
    const ready = await navigator.serviceWorker.ready;
    (registration.active ?? ready.active)?.postMessage({
      type: "refresh",
      force: options.force === true,
    });
  } catch {
    // Not allowed here (private window, old browser): nothing is lost, the timer page just needs signal.
  }
}

/**
 * Sign-out: the worker's kept copies (the timer page and its files) are
 * deleted. They hold nothing personal, but a signed-out phone keeps nothing.
 * The worker is asked to do it (it waits for a refresh in progress) and the
 * page deletes them too, so it works with no worker running. Never throws.
 */
export async function forgetWorkerCopies(): Promise<void> {
  try {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      const registration = await navigator.serviceWorker.getRegistration("/");
      registration?.active?.postMessage({ type: "forget" });
    }
  } catch {
    // Carry on: the page deletes them below.
  }
  try {
    if (typeof caches === "undefined") return;
    for (const name of await caches.keys()) {
      if (name.indexOf(CACHE_PREFIX) === 0) await caches.delete(name);
    }
  } catch {
    // Nothing more can be done from here.
  }
}
