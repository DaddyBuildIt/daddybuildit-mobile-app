import "fake-indexeddb/auto";
import { act, render, screen, waitFor } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TimerPage } from "@/app/timer/TimerPage";
import { enqueue } from "@/lib/offline/outbox";
import { closeStoreForTests, getProfile, listItems, saveProfile } from "@/lib/offline/store";
import { PERSON_HEADER, SHOP_HEADER } from "@/lib/written-by";

/**
 * The /timer page on a shared phone. Person A saved time on this phone and
 * left without signing out; their session ran out. The fake server below
 * answers as whoever is signed in now, and refuses a call that says it was
 * written by someone else (as the real API does).
 */

const A = { userId: "user-a", shopId: "shop-1", email: "a@example.com" };
const B = { userId: "user-b", shopId: "shop-1", email: "b@example.com" };
const A_TITLE = "A's walnut table";
const A_JOBS = { jobs: { inProgress: [{ id: "job-a", title: A_TITLE, stages: ["Design"] }] } };
const B_JOBS = {
  jobs: { inProgress: [{ id: "job-b", title: "B's oak bench", stages: ["Work"] }] },
};

type Person = typeof A;
interface Call {
  path: string;
  method: string;
  headers: Record<string, string>;
  /** Who the server took it to be from (the session), when it was taken. */
  as: string | null;
}

let signedIn: Person | null;
let calls: Call[];
/** Answers that hang until released (a signal that is there but gives no answer). */
let hang: boolean;

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const timeEntriesSent = () =>
  calls.filter((c) => c.method === "POST" && c.path.endsWith("/time-entries"));

function fakeServer() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const headers = { ...((init?.headers ?? {}) as Record<string, string>) };
    const call: Call = { path, method, headers, as: null };
    calls.push(call);
    if (hang) return new Promise<Response>(() => {});
    const who = signedIn;
    if (!who)
      return answer(401, { error: { code: "signed_out", message: "Please sign in again." } });
    const person = headers[PERSON_HEADER];
    const shop = headers[SHOP_HEADER];
    if ((person && person !== who.userId) || (shop && shop !== who.shopId)) {
      return answer(409, { error: { code: "other_person", message: "Someone else's." } });
    }
    call.as = who.userId;
    if (path === "/api/v1/me") {
      return answer(200, { user: { email: who.email, name: "Demo" }, shop: null });
    }
    if (path === "/api/v1/jobs" && method === "GET") {
      return answer(200, who.userId === A.userId ? A_JOBS : B_JOBS);
    }
    if (method === "POST" && path.endsWith("/time-entries")) {
      return answer(201, { entry: { id: "e" } });
    }
    return answer(404, { error: { code: "not_found", message: "Not here." } });
  });
}

const setOnline = (value: boolean) => {
  Object.defineProperty(navigator, "onLine", { value, configurable: true });
  window.dispatchEvent(new Event(value ? "online" : "offline"));
};

/** Records whether A's job title was ever on the screen, even for a moment. */
function watchForTitle(title: string) {
  const seen = { ever: false };
  const look = () => {
    if (document.body.textContent?.includes(title)) seen.ever = true;
  };
  const observer = new MutationObserver(look);
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  return {
    seen,
    stop: () => {
      look();
      observer.disconnect();
    },
  };
}

/** A left this on the phone: their profile, their jobs, and one entry waiting to send. */
async function phoneLeftByA() {
  await saveProfile({
    ...A,
    jobs: [{ id: "job-a", title: A_TITLE, stages: ["Design"] }],
    savedAt: 1,
  });
  await enqueue({
    userId: A.userId,
    shopId: A.shopId,
    id: "c-1",
    path: "/api/v1/jobs/job-a/time-entries",
    body: { clientId: "c-1", stage: "Design", minutes: 15 },
  });
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 150)));

beforeEach(async () => {
  await closeStoreForTests();
  globalThis.indexedDB = new IDBFactory();
  calls = [];
  hang = false;
  signedIn = null;
  vi.stubGlobal("fetch", fakeServer());
});
afterEach(async () => {
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  await closeStoreForTests();
});

describe("the timer page on a shared phone", () => {
  it("another person signed in: shows nothing of A's, sends nothing as them, and keeps A's entry for A", async () => {
    await phoneLeftByA();
    signedIn = B;
    const watch = watchForTitle(A_TITLE);
    render(<TimerPage />);
    await screen.findByText("Nothing is saved on this phone yet");
    await settle();
    watch.stop();

    expect(watch.seen.ever).toBe(false);
    expect(timeEntriesSent()).toEqual([]);
    expect(calls.some((c) => c.as === B.userId && c.method === "POST")).toBe(false);
    expect(screen.queryByText(/waiting to send/)).toBeNull();
    // A's profile is forgotten, the way the app does for another email...
    expect(await getProfile()).toBeNull();
    // ...and A's entry is still on the phone, under A, waiting (not refused, not dropped).
    const kept = await listItems(A);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ state: "waiting", attempts: 0 });
  });

  it("nobody signed in: shows nothing of A's and sends nothing", async () => {
    await phoneLeftByA();
    signedIn = null;
    const watch = watchForTitle(A_TITLE);
    render(<TimerPage />);
    await screen.findByText(/You are signed out/);
    await settle();
    watch.stop();

    expect(watch.seen.ever).toBe(false);
    expect(timeEntriesSent()).toEqual([]);
    expect(await getProfile()).toBeNull();
    expect(await listItems(A)).toHaveLength(1);
  });

  it("the same person: shows their jobs and sends what waits exactly once, saying who wrote it", async () => {
    await phoneLeftByA();
    signedIn = A;
    render(<TimerPage />);
    await screen.findByLabelText("Job");
    expect(screen.getByRole("option", { name: A_TITLE })).toBeInTheDocument();
    await waitFor(() => expect(timeEntriesSent()).toHaveLength(1));
    await waitFor(async () => expect(await listItems(A)).toEqual([]));
    await settle();

    const [sent] = timeEntriesSent();
    expect(sent!.as).toBe(A.userId);
    expect(sent!.headers[PERSON_HEADER]).toBe(A.userId);
    expect(sent!.headers[SHOP_HEADER]).toBe(A.shopId);
    expect(sent!.headers["Idempotency-Key"]).toBe("c-1");
    // Who is signed in was known before anything was sent.
    const check = calls.findIndex((c) => c.path === "/api/v1/jobs" && c.method === "GET");
    expect(check).toBeGreaterThanOrEqual(0);
    expect(check).toBeLessThan(calls.indexOf(sent!));
    expect(timeEntriesSent()).toHaveLength(1);
  });

  it("no signal: the last person's timer works, nothing is sent; with signal it checks first, then sends once", async () => {
    await phoneLeftByA();
    setOnline(false);
    render(<TimerPage />);
    await screen.findByLabelText("Job");
    expect(screen.getByRole("option", { name: A_TITLE })).toBeInTheDocument();
    expect(await screen.findByText("1 entry waiting to send")).toBeInTheDocument();
    await settle();
    expect(calls).toEqual([]);

    signedIn = A;
    await act(async () => setOnline(true));
    await waitFor(() => expect(timeEntriesSent()).toHaveLength(1));
    await waitFor(async () => expect(await listItems(A)).toEqual([]));
    const check = calls.findIndex((c) => c.path === "/api/v1/jobs");
    expect(check).toBeLessThan(calls.indexOf(timeEntriesSent()[0]!));
    await settle();
    expect(timeEntriesSent()).toHaveLength(1);
  });

  it("no signal, then another person's signal: A's jobs go away and A's entry stays for A", async () => {
    await phoneLeftByA();
    setOnline(false);
    render(<TimerPage />);
    await screen.findByLabelText("Job");

    signedIn = B;
    await act(async () => setOnline(true));
    await screen.findByText("Nothing is saved on this phone yet");
    await settle();
    expect(screen.queryByText(A_TITLE)).toBeNull();
    expect(timeEntriesSent()).toEqual([]);
    expect(await listItems(A)).toHaveLength(1);
  });

  it("signal but no answer: after a short wait the kept timer shows, and nothing is sent", async () => {
    await phoneLeftByA();
    hang = true;
    render(<TimerPage checkWaitMs={50} />);
    await screen.findByLabelText("Job");
    expect(await screen.findByText(/could not check who is signed in/)).toBeInTheDocument();
    await settle();
    expect(timeEntriesSent()).toEqual([]);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(await listItems(A)).toHaveLength(1);
  });

  it("someone else signs in while the page is open: the server refuses A's entry, it stays, and the page lets go", async () => {
    signedIn = A;
    await saveProfile({
      ...A,
      jobs: [{ id: "job-a", title: A_TITLE, stages: ["Design"] }],
      savedAt: 1,
    });
    render(<TimerPage />);
    await screen.findByLabelText("Job");
    await settle();

    // A's session ends and B signs in elsewhere on this phone; then this page saves A's time.
    signedIn = B;
    await act(async () => {
      await enqueue({
        userId: A.userId,
        shopId: A.shopId,
        path: "/api/v1/jobs/job-a/time-entries",
        body: { clientId: "c-2", stage: "Design", minutes: 5 },
      });
    });
    await screen.findByText("Nothing is saved on this phone yet");
    await settle();
    expect(calls.some((c) => c.method === "POST" && c.as !== null)).toBe(false);
    const kept = await listItems(A);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ state: "waiting", attempts: 0 });
  });
});
