"use strict";

/*
 * Benchbook's service worker. It has one job: when the phone has no signal and
 * the maker opens the app, show the timer page, so a running timer can be seen
 * and stopped and time can be added. That is all it does.
 *
 * WHAT IT KEEPS (and nothing else, ever):
 *   - the /timer page (its HTML is the same for everyone and holds nothing personal)
 *   - the script, style and font files that page needs (/_next/static/..., which
 *     carry a hash of their content in their names)
 *   - the manifest and the app icons
 *
 * WHAT IT MUST NEVER KEEP OR ANSWER: any /api/ call, any /app/ page (made for one
 * signed-in person), any /q/ page (a customer's private link), the sign-in pages,
 * or anything else. For all of those it does not call respondWith at all, so the
 * browser behaves exactly as if there were no worker.
 *
 * HOW A NEW RELEASE REPLACES THE OLD FILES (see apps/web/README.md):
 *   - Files are kept in "generations": one cache per refresh, named
 *     benchbook-timer-v<VERSION>-<time>. A refresh fetches the page and every file
 *     it needs, writes the files first and the page LAST. A generation without
 *     the page is incomplete and is never used, so the page and its files always
 *     match.
 *   - The newest complete generation answers. The one before it is kept too, so
 *     a page opened a moment before a refresh can still load its files. Anything
 *     older, anything incomplete and every cache of an older VERSION is deleted.
 *   - If a refresh fails half way (the signal dropped), the new generation is
 *     deleted and the old one carries on, whole.
 *   - Refreshes run when the worker installs, whenever /timer is opened with
 *     signal, and when the app asks (on load, at most every 5 minutes, and
 *     whenever the signal returns).
 *   - On sign-out the app sends {type: "forget"}: the worker deletes every kept
 *     generation and says so on the port it was given.
 *   - A refresh and a forget TAKE TURNS, in the order they were asked for. A
 *     forget never deletes a generation that is still being filled, and a
 *     refresh asked for after a forget always makes its own generation; it
 *     never shares one from before the sign-out, which is about to be deleted.
 *   - Change VERSION when this file's rules change: activating deletes the
 *     caches of every other VERSION.
 */

var VERSION = "1";
var PREFIX = "benchbook-timer-";
var CURRENT = PREFIX + "v" + VERSION + "-";
var PAGE = "/timer";
var FIXED = ["/manifest.webmanifest", "/icon.svg", "/icon-192.png", "/apple-touch-icon.png"];
var STATIC_DIR = "/_next/static/";
var REFRESH_EVERY_MS = 5 * 60 * 1000;
var GENERATIONS = 2;

// ---------------------------------------------------------------------------
// The rules: pure, and tested on their own (tests/unit/service-worker.test.ts)
// ---------------------------------------------------------------------------

/** A file under /_next/static/. No tricks in the path. */
function isStaticFile(path) {
  return path.indexOf(STATIC_DIR) === 0 && path.indexOf("..") < 0 && path.indexOf("//") < 0;
}

/** The whole list of what may be kept, by path. */
function mayKeep(path) {
  return path === PAGE || FIXED.indexOf(path) >= 0 || isStaticFile(path);
}

/**
 * What the worker does with a request:
 *   "page"  a visit to /timer: network, refreshed in the background, kept page if no signal
 *   "app"   a visit to /app or /app/...: network, the timer page if no signal
 *   "file"  a kept file (script, style, font, icon, manifest)
 *   null    anything else: do not touch it
 */
function route(request, origin) {
  if (request.method !== "GET") return null;
  var url;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  var path = url.pathname;
  if (request.mode === "navigate") {
    if (path === PAGE) return "page";
    if (path === "/app" || path.indexOf("/app/") === 0) return "app";
    return null;
  }
  return path !== PAGE && mayKeep(path) ? "file" : null;
}

/** The kept files named in a page or a style file: only what mayKeep allows, once each. */
function filesIn(text, base, origin) {
  var found = [];
  var add = function (raw) {
    var url;
    try {
      url = new URL(raw, base);
    } catch {
      return;
    }
    if (url.origin !== origin || !isStaticFile(url.pathname)) return;
    var key = url.pathname + url.search;
    if (found.indexOf(key) < 0) found.push(key);
  };
  var fromMarkup = /\/_next\/static\/[A-Za-z0-9_\-.\/%~@+]+(?:\?[A-Za-z0-9_\-.=%]+)?/g;
  var fromStyle = /url\(\s*["']?([^"')\s]+)["']?\s*\)/g;
  var m;
  while ((m = fromMarkup.exec(text))) add(m[0]);
  while ((m = fromStyle.exec(text))) add(m[1]);
  return found;
}

/** Which generations to keep: the newest complete ones. Everything else goes. */
function toDelete(allNames, completeNewestFirst) {
  var keep = completeNewestFirst.slice(0, GENERATIONS);
  return allNames.filter(function (name) {
    return name.indexOf(PREFIX) === 0 && keep.indexOf(name) < 0;
  });
}

// ---------------------------------------------------------------------------
// The kept generations
// ---------------------------------------------------------------------------

/** The number in a generation's name. It only ever rises, even if the phone's clock goes back. */
function stampOf(name) {
  return Number(name.slice(CURRENT.length));
}

/** Names of this VERSION's generations (complete or not), newest first. */
async function generations() {
  var names = (await caches.keys()).filter(function (n) {
    return n.indexOf(CURRENT) === 0;
  });
  names.sort(function (a, b) {
    return stampOf(b) - stampOf(a);
  });
  return names;
}

/** Names of this VERSION's complete generations (those holding the page), newest first. */
async function completeGenerations() {
  var names = await generations();
  var complete = [];
  for (var i = 0; i < names.length; i++) {
    var cache = await caches.open(names[i]);
    if (await cache.match(PAGE, { ignoreVary: true })) complete.push(names[i]);
  }
  return complete;
}

/** A kept answer for this address, from the newest generation that has it. */
async function kept(address) {
  var names = await completeGenerations();
  for (var i = 0; i < names.length; i++) {
    var cache = await caches.open(names[i]);
    var hit = await cache.match(address, { ignoreVary: true });
    if (hit) return hit;
  }
  return null;
}

async function dropOld() {
  var complete = await completeGenerations();
  var doomed = toDelete(await caches.keys(), complete);
  await Promise.all(
    doomed.map(function (name) {
      return caches.delete(name);
    }),
  );
}

async function fetchOk(address) {
  var response = await fetch(address, { credentials: "omit", cache: "no-cache" });
  if (!response.ok || response.status !== 200 || response.redirected) {
    throw new Error("not kept: " + address);
  }
  return response;
}

/** The last piece of work asked for. Everything that changes what is kept waits for it. */
var turns = Promise.resolve();

function nothing() {}

/** Runs work that changes what is kept one piece at a time, in the order asked. */
function inTurn(work) {
  var mine = turns.then(work);
  turns = mine.then(nothing, nothing);
  return mine;
}

/** The refresh a new request may share: asked for since the last forget, and not finished yet. */
var shared = null;

/** Fetches the page and its files and keeps them as a new generation. One at a time. */
function refresh(force) {
  if (!shared) {
    var mine = inTurn(function () {
      return makeGeneration(force);
    });
    var over = function () {
      if (shared === mine) shared = null;
    };
    shared = mine;
    mine.then(over, over);
  }
  return shared;
}

function refreshQuietly(force) {
  return refresh(force).catch(function () {
    // No signal or a bad answer: the generation we have carries on.
  });
}

async function makeGeneration(force) {
  var origin = self.location.origin;
  var have = await completeGenerations();
  if (!force && have.length > 0) {
    var age = Date.now() - stampOf(have[0]);
    if (age >= 0 && age < REFRESH_EVERY_MS) return "fresh";
  }
  var page = await fetchOk(PAGE);
  var type = page.headers.get("content-type") || "";
  var html = await page.clone().text();
  // The marker proves this is our page and not, say, a sign-in page of a network that wants a login.
  if (type.indexOf("text/html") < 0 || html.indexOf('data-bb-page="timer"') < 0) {
    throw new Error("not the timer page");
  }
  var files = filesIn(html, origin + PAGE, origin);
  // Newer than every generation we hold, even if the phone's clock was put back.
  var newest = (await generations())[0];
  var name = CURRENT + String(Math.max(Date.now(), newest ? stampOf(newest) + 1 : 0));
  var cache = await caches.open(name);
  try {
    // Style files may name fonts and pictures: those are needed too.
    for (var i = 0; i < files.length; i++) {
      var file = await fetchOk(files[i]);
      if (/\.css(\?|$)/.test(files[i])) {
        var more = filesIn(await file.clone().text(), origin + files[i], origin);
        more.forEach(function (extra) {
          if (files.indexOf(extra) < 0) files.push(extra);
        });
      }
      await cache.put(files[i], file);
    }
    for (var j = 0; j < FIXED.length; j++) {
      // Icons and the manifest are nice to have: a miss does not stop the page being kept.
      try {
        await cache.put(FIXED[j], await fetchOk(FIXED[j]));
      } catch {
        // Leave it out.
      }
    }
    // The page goes in last: a generation with the page is a whole one.
    await cache.put(PAGE, page);
  } catch (error) {
    await caches.delete(name);
    throw error;
  }
  await dropOld();
  return "made";
}

// ---------------------------------------------------------------------------
// The three events
// ---------------------------------------------------------------------------

self.addEventListener("install", function (event) {
  // If the page cannot be kept (no signal now), the worker is not installed and the app tries again later.
  event.waitUntil(
    refresh(true).then(function () {
      return self.skipWaiting();
    }),
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    (async function () {
      await inTurn(dropOld);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", function (event) {
  var data = event.data;
  if (data && data.type === "refresh") event.waitUntil(refreshQuietly(data.force === true));
  if (data && data.type === "forget") {
    // The app waits for this answer, so nothing is kept by the time sign-out moves on.
    var port = event.ports && event.ports[0];
    var answer = function (ok) {
      return function () {
        if (port) port.postMessage({ type: "forgotten", ok: ok });
      };
    };
    event.waitUntil(forgetAll().then(answer(true), answer(false)));
  }
});

/**
 * Deletes every kept generation (all versions). It takes its turn: after every
 * refresh asked for before it, and before every refresh asked for after it.
 */
function forgetAll() {
  // A refresh asked for from now on must make its own generation, after this.
  shared = null;
  return inTurn(async function () {
    var names = await caches.keys();
    await Promise.all(
      names
        .filter(function (name) {
          return name.indexOf(PREFIX) === 0;
        })
        .map(function (name) {
          return caches.delete(name);
        }),
    );
  });
}

self.addEventListener("fetch", function (event) {
  var kind = route(event.request, self.location.origin);
  // Not ours: no respondWith, so the browser does what it always did.
  if (kind === null) return;
  if (kind === "file") {
    event.respondWith(answerFile(event.request));
    return;
  }
  var answer = answerVisit(event.request, kind);
  event.respondWith(answer);
  if (kind === "page") {
    // A new release replaces the kept page in the background, after the visitor has theirs.
    event.waitUntil(answer.then(refreshQuietlyIfOnline, function () {}));
  }
});

function refreshQuietlyIfOnline(response) {
  return response && response.type !== "error" && !response.headers.get("x-bb-offline")
    ? refreshQuietly(true)
    : undefined;
}

/** A visit: the network as always, and only when there is no network, the kept timer page. */
async function answerVisit(request, kind) {
  try {
    return await fetch(request);
  } catch {
    var page = await kept(PAGE);
    if (!page) return Response.error();
    if (kind === "page") return withMarker(page);
    // The home screen icon opens /app: with no signal, that lands on the timer.
    return Response.redirect(new URL(PAGE, self.location.origin).href, 302);
  }
}

function withMarker(response) {
  var headers = new Headers(response.headers);
  headers.set("x-bb-offline", "1");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: headers,
  });
}

/** A kept file: hashed files from the phone first; the manifest and icons from the network first. */
async function answerFile(request) {
  var url = new URL(request.url);
  var address = url.pathname + url.search;
  var hit = await kept(address);
  if (hit && isStaticFile(url.pathname)) return hit;
  try {
    return await fetch(request);
  } catch {
    return hit || Response.error();
  }
}
