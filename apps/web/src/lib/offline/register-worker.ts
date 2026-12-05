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

/** How long sign-out waits for the worker to say its copies are gone. The worker finishes either way. */
export const FORGET_WAIT_MS = 4000;

type ForgetAnswer = "done" | "failed" | "no answer";

/** The worker that is in charge of this site right now, if there is one. */
async function activeWorker(): Promise<ServiceWorker | null> {
  try {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
    return (await navigator.serviceWorker.getRegistration("/"))?.active ?? null;
  } catch {
    return null;
  }
}

/** Asks the worker to delete its copies and waits for its answer, but not for ever. */
function askToForget(worker: ServiceWorker): Promise<ForgetAnswer> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    let over = false;
    const finish = (answer: ForgetAnswer) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      channel.port1.close();
      resolve(answer);
    };
    const timer = setTimeout(() => finish("no answer"), FORGET_WAIT_MS);
    channel.port1.onmessage = (event: MessageEvent<{ ok?: boolean } | null>) =>
      finish(event.data?.ok === false ? "failed" : "done");
    try {
      worker.postMessage({ type: "forget" }, [channel.port2]);
    } catch {
      finish("failed");
    }
  });
}

/**
 * Sign-out: the worker's kept copies (the timer page and its files) are
 * deleted. They hold nothing personal, but a signed-out phone keeps nothing.
 *
 * With a worker in charge, the worker deletes them and the page waits for its
 * answer. The page must not delete them as well: the worker takes a forget and
 * a refresh in turn, and a delete from the page could remove a copy the worker
 * is making for the next visit. If the worker is busy for longer than the
 * wait, sign-out goes on and the worker still deletes them in its turn.
 *
 * With no worker to ask, or one that says it could not, the page deletes them
 * itself. Never throws.
 */
export async function forgetWorkerCopies(): Promise<void> {
  const worker = await activeWorker();
  if (worker && (await askToForget(worker)) !== "failed") return;
  try {
    if (typeof caches === "undefined") return;
    for (const name of await caches.keys()) {
      if (name.indexOf(CACHE_PREFIX) === 0) await caches.delete(name);
    }
  } catch {
    // Nothing more can be done from here.
  }
}
