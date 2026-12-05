// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";

/**
 * public/sw.js is plain JavaScript for the browser, so the tests run the very
 * same file in a small made-up worker: a fake cache store, a fake network and
 * fake events. The real browser proves the rest (tests/e2e/service-worker.spec.ts).
 */

const ORIGIN = "https://benchbook.test";
const SOURCE = readFileSync(path.join(__dirname, "../../public/sw.js"), "utf8");

const HTML = (extra = "") =>
  `<html><link rel="stylesheet" href="/_next/static/chunks/app.css"><body><main data-bb-page="timer"></main>` +
  `<script src="/_next/static/chunks/main-aaa.js"></script>` +
  `<script>self.__x=["/_next/static/chunks/page-bbb.js?dpl=1"]</script>${extra}</body></html>`;

/** The few things the tests read from the worker's top level. */
interface WorkerGlobals {
  mayKeep: (path: string) => boolean;
  route: (request: { url: string; mode: string; method: string }, origin: string) => string | null;
  filesIn: (text: string, base: string, origin: string) => string[];
}
interface CacheStore {
  open: (name: string) => Promise<{ put: (k: string, r: Response) => Promise<void> }>;
  delete: (name: string) => Promise<boolean>;
}
type WorkerEvent = Record<string, unknown>;

interface Fake {
  context: { caches: CacheStore; fetch: (input: string, init?: unknown) => Promise<Response> };
  listeners: Record<string, (event: WorkerEvent) => void>;
  store: Map<string, Map<string, Response>>;
  network: Map<string, () => Response>;
  asked: string[];
  offline: boolean;
  /** A path whose answer waits until the test lets it go: a slow connection. */
  held: Map<string, Promise<void>>;
}

function html(body: string, status = 200) {
  return () => new Response(body, { status, headers: { "Content-Type": "text/html" } });
}
const file =
  (body: string, type = "text/javascript") =>
  () =>
    new Response(body, { status: 200, headers: { "Content-Type": type } });

function makeWorker(): Fake {
  const store = new Map<string, Map<string, Response>>();
  const network = new Map<string, () => Response>();
  const listeners: Fake["listeners"] = {};
  const fake: Fake = {
    context: {} as Fake["context"],
    listeners,
    store,
    network,
    asked: [],
    offline: false,
    held: new Map(),
  };
  const key = (k: string | Request) => new URL(typeof k === "string" ? k : k.url, ORIGIN).href;
  const cacheOf = (name: string) => ({
    async put(k: string | Request, res: Response) {
      store.get(name)!.set(key(k), res);
    },
    async match(k: string | Request) {
      return store.get(name)!.get(key(k))?.clone();
    },
  });
  const caches = {
    async keys() {
      return [...store.keys()];
    },
    async open(name: string) {
      if (!store.has(name)) store.set(name, new Map());
      return cacheOf(name);
    },
    async delete(name: string) {
      return store.delete(name);
    },
  };
  const fetchFake = async (input: string | Request) => {
    const url = key(input);
    fake.asked.push(url);
    await fake.held.get(new URL(url).pathname);
    if (fake.offline) throw new TypeError("no signal");
    const make = network.get(new URL(url).pathname);
    if (!make) return new Response("missing", { status: 404 });
    return make();
  };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: (e: WorkerEvent) => void) => {
      listeners[type] = fn;
    },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  fake.context = vm.createContext({
    self,
    caches,
    fetch: fetchFake,
    Response,
    Headers,
    URL,
    Request,
    Promise,
    Date,
    Number,
    String,
    Error,
    TypeError,
    RegExp,
  }) as Fake["context"];
  vm.runInContext(SOURCE, fake.context);
  return fake;
}

function serveRelease(fake: Fake, tag = "a") {
  fake.network.set("/timer", html(HTML(`<!-- ${tag} -->`)));
  fake.network.set(
    "/_next/static/chunks/app.css",
    file("@font-face{src:url(../media/f.woff2)}", "text/css"),
  );
  fake.network.set("/_next/static/chunks/main-aaa.js", file(`main ${tag}`));
  fake.network.set("/_next/static/chunks/page-bbb.js", file(`page ${tag}`));
  fake.network.set("/_next/static/media/f.woff2", file("font", "font/woff2"));
  fake.network.set("/manifest.webmanifest", file("{}", "application/json"));
  fake.network.set("/icon.svg", file("<svg/>", "image/svg+xml"));
  fake.network.set("/icon-192.png", file("png", "image/png"));
  fake.network.set("/apple-touch-icon.png", file("png", "image/png"));
}

async function install(fake: Fake) {
  let done: Promise<unknown> = Promise.resolve();
  fake.listeners.install!({ waitUntil: (p: Promise<unknown>) => (done = p) });
  await done;
  fake.listeners.activate!({ waitUntil: (p: Promise<unknown>) => (done = p) });
  await done;
}

/** Sends a request through the worker. Answers null when the worker did not call respondWith. */
async function ask(
  fake: Fake,
  url: string,
  options: { mode?: string; method?: string } = {},
): Promise<{ res: Response | null; later: Promise<unknown>[] }> {
  let answer: Promise<Response> | null = null;
  const later: Promise<unknown>[] = [];
  fake.listeners.fetch!({
    request: {
      url: ORIGIN + url,
      method: options.method ?? "GET",
      mode: options.mode ?? "no-cors",
    },
    respondWith: (p: Promise<Response>) => {
      answer = p;
    },
    waitUntil: (p: Promise<unknown>) => later.push(p),
  });
  return { res: answer ? await answer : null, later };
}

const allKept = (fake: Fake) =>
  [...fake.store.values()].flatMap((cache) => [...cache.keys()].map((k) => k.slice(ORIGIN.length)));

let fake: Fake;
beforeEach(() => {
  fake = makeWorker();
  serveRelease(fake);
});

describe("what the worker may keep", () => {
  const rule = (p: string) => (fake.context as unknown as WorkerGlobals).mayKeep(p) as boolean;
  it("allows only the timer page, the icons, the manifest and hashed files", () => {
    for (const ok of [
      "/timer",
      "/manifest.webmanifest",
      "/icon.svg",
      "/icon-192.png",
      "/apple-touch-icon.png",
      "/_next/static/chunks/a-123.js",
      "/_next/static/media/font.woff2",
    ]) {
      expect(rule(ok), ok).toBe(true);
    }
  });
  it("refuses everything else, however it is written", () => {
    for (const no of [
      "/",
      "/app",
      "/app/jobs/1",
      "/q/abc",
      "/q",
      "/sign-in",
      "/api/v1/me",
      "/api/v1/jobs",
      "/_next/image",
      "/_next/data/x.json",
      "/_next/static/../../api/v1/me",
      "/_next//static/x.js",
      "/timer/extra",
      "/icon-512.png",
      "/sw.js",
    ]) {
      expect(rule(no), no).toBe(false);
    }
  });
});

describe("what the worker handles", () => {
  const req = (url: string, mode = "no-cors", method = "GET") =>
    (fake.context as unknown as WorkerGlobals).route({ url: ORIGIN + url, mode, method }, ORIGIN);
  it("handles visits to /timer, /app and /app/...", () => {
    expect(req("/timer", "navigate")).toBe("page");
    expect(req("/timer?x=1", "navigate")).toBe("page");
    expect(req("/app", "navigate")).toBe("app");
    expect(req("/app/jobs/abc", "navigate")).toBe("app");
  });
  it("leaves alone every other visit, every API call, other sites and any change of data", () => {
    expect(req("/q/some-token", "navigate")).toBeNull();
    expect(req("/sign-in", "navigate")).toBeNull();
    expect(req("/appendix", "navigate")).toBeNull();
    expect(req("/api/v1/jobs")).toBeNull();
    expect(req("/api/v1/jobs", "cors")).toBeNull();
    expect(req("/app/quotes")).toBeNull(); // not a visit: a data request
    expect(req("/timer")).toBeNull(); // a data request for the timer page
    expect(req("/timer", "navigate", "POST")).toBeNull();
    expect(
      (fake.context as unknown as WorkerGlobals).route(
        { url: "https://evil.test/_next/static/x.js", mode: "no-cors", method: "GET" },
        ORIGIN,
      ),
    ).toBeNull();
  });
  it("handles kept files only", () => {
    expect(req("/_next/static/chunks/a.js")).toBe("file");
    expect(req("/icon-192.png")).toBe("file");
    expect(req("/manifest.webmanifest")).toBe("file");
    expect(req("/other.js")).toBeNull();
  });
});

describe("files named in a page or a style file", () => {
  it("finds only kept files, once each, and resolves style urls", () => {
    const found = (fake.context as unknown as WorkerGlobals).filesIn(
      `<script src="/_next/static/a.js"></script>"/_next/static/a.js" "/api/v1/me" "/app/x" ` +
        `url(../media/f.woff2) url("data:image/png;base64,AAA") url(https://evil.test/x.png) url(/q/secret)`,
      ORIGIN + "/_next/static/chunks/app.css",
      ORIGIN,
    ) as string[];
    expect(found).toEqual(["/_next/static/a.js", "/_next/static/media/f.woff2"]);
  });
});

describe("installing", () => {
  it("keeps the page and its files, and nothing else", async () => {
    await install(fake);
    expect(allKept(fake).sort()).toEqual(
      [
        "/timer",
        "/_next/static/chunks/app.css",
        "/_next/static/chunks/main-aaa.js",
        "/_next/static/chunks/page-bbb.js?dpl=1",
        "/_next/static/media/f.woff2",
        "/manifest.webmanifest",
        "/icon.svg",
        "/icon-192.png",
        "/apple-touch-icon.png",
      ].sort(),
    );
    for (const k of allKept(fake))
      expect((fake.context as unknown as WorkerGlobals).mayKeep(k.split("?")[0]!), k).toBe(true);
  });

  it("asks for the page without cookies", async () => {
    let seen: unknown;
    const original = fake.context.fetch;
    fake.context.fetch = (input: string, init: unknown) => {
      if (String(input) === "/timer") seen = init;
      return original(input);
    };
    await install(fake);
    expect(seen).toMatchObject({ credentials: "omit" });
  });

  it("does not keep a page that is not ours (a login page of a network)", async () => {
    fake.network.set("/timer", html("<html>Sign in to this Wi-Fi</html>"));
    const done: Promise<unknown>[] = [];
    fake.listeners.install!({ waitUntil: (p: Promise<unknown>) => done.push(p) });
    await expect(done[0]).rejects.toThrow();
    expect(allKept(fake)).toEqual([]);
  });

  it("does not keep a page that redirects, fails, or has a missing file", async () => {
    fake.network.set("/timer", html(HTML(), 500));
    let done: Promise<unknown> = Promise.resolve();
    fake.listeners.install!({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await expect(done).rejects.toThrow();
    fake.network.set("/timer", html(HTML()));
    fake.network.delete("/_next/static/chunks/page-bbb.js");
    fake.listeners.install!({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await expect(done).rejects.toThrow();
    expect(allKept(fake)).toEqual([]); // the half-made generation was removed
  });
});

describe("with no signal", () => {
  beforeEach(async () => {
    await install(fake);
    fake.offline = true;
  });

  it("answers a visit to /timer with the kept page", async () => {
    const { res } = await ask(fake, "/timer", { mode: "navigate" });
    expect(await res!.text()).toContain('data-bb-page="timer"');
  });

  it("sends a visit to /app or /app/... to the timer page", async () => {
    for (const p of ["/app", "/app/jobs/abc", "/app/quotes"]) {
      const { res } = await ask(fake, p, { mode: "navigate" });
      expect(res!.status, p).toBe(302);
      expect(res!.headers.get("location"), p).toBe(ORIGIN + "/timer");
    }
  });

  it("answers kept files from the phone", async () => {
    const { res } = await ask(fake, "/_next/static/chunks/main-aaa.js");
    expect(await res!.text()).toBe("main a");
  });

  it("does not answer anything else: no respondWith at all", async () => {
    for (const [p, mode] of [
      ["/q/some-token", "navigate"],
      ["/sign-in", "navigate"],
      ["/api/v1/me", "cors"],
      ["/api/v1/jobs", "cors"],
      ["/app/quotes", "cors"],
      ["/", "navigate"],
    ] as const) {
      const { res } = await ask(fake, p, { mode });
      expect(res, p).toBeNull();
    }
  });

  it("a kept-file address that was never kept goes to the network, which fails as it would without a worker", async () => {
    const { res } = await ask(fake, "/_next/static/chunks/never-kept.js");
    expect(res!.type).toBe("error");
  });

  it("never stores anything while answering", async () => {
    const before = JSON.stringify(allKept(fake));
    await ask(fake, "/api/v1/me", { mode: "cors" });
    await ask(fake, "/app", { mode: "navigate" });
    await ask(fake, "/q/x", { mode: "navigate" });
    expect(JSON.stringify(allKept(fake))).toBe(before);
  });
});

describe("with signal", () => {
  beforeEach(async () => {
    await install(fake);
  });

  it("sends a visit to the network as always, and refreshes /timer behind it", async () => {
    serveRelease(fake, "b");
    const { res, later } = await ask(fake, "/timer", { mode: "navigate" });
    expect(await res!.text()).toContain("<!-- b -->");
    await Promise.all(later);
    const { res: kept } = await ask(fake, "/timer", { mode: "navigate" });
    expect(await kept!.text()).toContain("<!-- b -->");
  });

  it("passes /app to the network", async () => {
    fake.network.set("/app", html("the app"));
    const { res } = await ask(fake, "/app", { mode: "navigate" });
    expect(await res!.text()).toBe("the app");
  });
});

describe("a new release", () => {
  it("replaces the page and its files together, keeping the one before", async () => {
    await install(fake);
    const first = [...fake.store.keys()];
    expect(first).toHaveLength(1);
    serveRelease(fake, "b");
    fake.network.set("/_next/static/chunks/main-aaa.js", file("main b"));
    await new Promise((r) => setTimeout(r, 3));
    let done: Promise<unknown>[] = [];
    fake.listeners.message!({
      data: { type: "refresh", force: true },
      waitUntil: (p: Promise<unknown>) => done.push(p),
    });
    await Promise.all(done);
    expect(fake.store.size).toBe(2);
    await new Promise((r) => setTimeout(r, 3));
    done = [];
    fake.listeners.message!({
      data: { type: "refresh", force: true },
      waitUntil: (p: Promise<unknown>) => done.push(p),
    });
    await Promise.all(done);
    expect(fake.store.size).toBe(2); // the oldest generation is gone
    expect(fake.store.has(first[0]!)).toBe(false);
  });

  it("a refresh that fails half way leaves the old generation whole", async () => {
    await install(fake);
    const before = [...fake.store.keys()];
    await new Promise((r) => setTimeout(r, 3));
    fake.network.set("/_next/static/media/f.woff2", () => new Response("gone", { status: 404 }));
    const done: Promise<unknown>[] = [];
    fake.listeners.message!({
      data: { type: "refresh", force: true },
      waitUntil: (p: Promise<unknown>) => done.push(p),
    });
    await Promise.all(done);
    expect([...fake.store.keys()]).toEqual(before);
    fake.offline = true;
    const { res } = await ask(fake, "/timer", { mode: "navigate" });
    expect(await res!.text()).toContain('data-bb-page="timer"');
  });

  it("does not refresh on its own message more than every five minutes unless told to", async () => {
    await install(fake);
    const asked = fake.asked.length;
    const done: Promise<unknown>[] = [];
    fake.listeners.message!({
      data: { type: "refresh" },
      waitUntil: (p: Promise<unknown>) => done.push(p),
    });
    await Promise.all(done);
    expect(fake.asked.length).toBe(asked);
  });

  it("deletes every kept generation when the app says the person signed out, and nothing else", async () => {
    await install(fake);
    const other = await fake.context.caches.open("someone-elses-cache");
    await other.put("/x", new Response("x"));
    expect([...fake.store.keys()].some((n) => n.startsWith("benchbook-timer-"))).toBe(true);
    const done: Promise<unknown>[] = [];
    fake.listeners.message!({
      data: { type: "forget" },
      waitUntil: (p: Promise<unknown>) => done.push(p),
    });
    await Promise.all(done);
    expect([...fake.store.keys()]).toEqual(["someone-elses-cache"]);
    // With no signal the timer page is no longer kept.
    fake.offline = true;
    const { res } = await ask(fake, "/timer", { mode: "navigate" });
    expect(res!.type).toBe("error");
  });

  it("removes caches of another version and incomplete generations when it activates", async () => {
    const old = await fake.context.caches.open("benchbook-timer-v0-1");
    await old.put("/timer", new Response("old"));
    const half = await fake.context.caches.open("benchbook-timer-v1-5");
    await half.put("/_next/static/chunks/main-aaa.js", new Response("half"));
    const other = await fake.context.caches.open("someone-elses-cache");
    await other.put("/x", new Response("x"));
    await install(fake);
    const names = [...fake.store.keys()];
    expect(names).toContain("someone-elses-cache");
    expect(names).not.toContain("benchbook-timer-v0-1");
    expect(names).not.toContain("benchbook-timer-v1-5");
    expect(names.filter((n) => n.startsWith("benchbook-timer-v1-"))).toHaveLength(1);
  });

  it("an old generation with a page that points at missing files is never the one that answers", async () => {
    const stale = await fake.context.caches.open("benchbook-timer-v1-1");
    await stale.put("/timer", new Response('<main data-bb-page="timer">STALE</main>'));
    await install(fake);
    fake.offline = true;
    const { res } = await ask(fake, "/timer", { mode: "navigate" });
    const text = await res!.text();
    expect(text).not.toContain("STALE");
    expect(text).toContain('data-bb-page="timer"');
  });
});

describe("a sign-out while the worker is busy", () => {
  const MAIN = "/_next/static/chunks/main-aaa.js";
  const generationsWithPage = (f: Fake) =>
    [...f.store.entries()]
      .filter(([, cache]) => cache.has(ORIGIN + "/timer"))
      .map(([name]) => name);
  const send = (f: Fake, data: unknown, ports?: unknown[]) => {
    const done: Promise<unknown>[] = [];
    f.listeners.message!({ data, ports, waitUntil: (p: Promise<unknown>) => done.push(p) });
    return done;
  };
  /** Makes one file slow, and waits until the worker is stuck asking for it. */
  async function slowFile(f: Fake) {
    let letGo = () => {};
    f.held.set(MAIN, new Promise<void>((resolve) => (letGo = resolve)));
    const before = f.asked.filter((u) => u.endsWith(MAIN)).length;
    return {
      stuck: async () => {
        for (let i = 0; i < 200 && f.asked.filter((u) => u.endsWith(MAIN)).length === before; i++)
          await new Promise((resolve) => setTimeout(resolve, 0));
        expect(f.asked.filter((u) => u.endsWith(MAIN)).length).toBe(before + 1);
      },
      letGo: () => {
        f.held.delete(MAIN);
        letGo();
      },
    };
  }

  it("the next visit keeps the page again, and that copy is not deleted with the old ones", async () => {
    await install(fake);
    // A refresh from before the sign-out is half way through a slow file.
    const slow = await slowFile(fake);
    const before = send(fake, { type: "refresh", force: true });
    await slow.stuck();
    // The person signs out, and the timer page is opened again straight away.
    const forgot = send(fake, { type: "forget" });
    const { res, later } = await ask(fake, "/timer", { mode: "navigate" });
    expect(res!.status).toBe(200);
    slow.letGo();
    await Promise.all([...before, ...forgot, ...later]);

    // One whole generation is kept: the one asked for after the sign-out.
    expect(generationsWithPage(fake)).toHaveLength(1);
    expect([...fake.store.keys()]).toEqual(generationsWithPage(fake));
    fake.offline = true;
    const offline = await ask(fake, "/timer", { mode: "navigate" });
    expect(await offline.res!.text()).toContain('data-bb-page="timer"');
  });

  it("deletes only when the refresh before it has ended, never under it", async () => {
    await install(fake);
    const slow = await slowFile(fake);
    const before = send(fake, { type: "refresh", force: true });
    await slow.stuck();
    const forgot = send(fake, { type: "forget" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Still waiting its turn: what was kept before is untouched.
    expect(generationsWithPage(fake)).toHaveLength(1);
    slow.letGo();
    await Promise.all([...before, ...forgot]);
    expect([...fake.store.keys()]).toEqual([]);
  });

  it("answers on the port it was given once the copies are gone", async () => {
    await install(fake);
    const answers: { said: unknown; keptThen: number }[] = [];
    const port = {
      postMessage: (said: unknown) => answers.push({ said, keptThen: fake.store.size }),
    };
    await Promise.all(send(fake, { type: "forget" }, [port]));
    expect(answers).toEqual([{ said: { type: "forgotten", ok: true }, keptThen: 0 }]);
  });

  it("says so on the port when the copies could not be deleted", async () => {
    await install(fake);
    const answers: unknown[] = [];
    fake.context.caches.delete = async () => {
      throw new Error("the phone would not delete it");
    };
    await Promise.all(
      send(fake, { type: "forget" }, [{ postMessage: (said: unknown) => answers.push(said) }]),
    );
    expect(answers).toEqual([{ type: "forgotten", ok: false }]);
  });

  it("two refreshes asked for together are still one", async () => {
    await install(fake);
    const asked = fake.asked.filter((u) => u.endsWith("/timer")).length;
    const done = [
      ...send(fake, { type: "refresh", force: true }),
      ...send(fake, { type: "refresh", force: true }),
    ];
    await Promise.all(done);
    expect(fake.asked.filter((u) => u.endsWith("/timer")).length).toBe(asked + 1);
  });
});

describe("a phone whose clock was put back", () => {
  it("still makes the newest generation the one that answers", async () => {
    const future = await fake.context.caches.open("benchbook-timer-v1-99999999999999");
    await future.put("/timer", new Response('<main data-bb-page="timer">FUTURE STALE</main>'));
    await install(fake);
    fake.offline = true;
    const { res } = await ask(fake, "/timer", { mode: "navigate" });
    const text = await res!.text();
    expect(text).not.toContain("FUTURE STALE");
    expect(text).toContain("<!-- a -->");
  });
});
