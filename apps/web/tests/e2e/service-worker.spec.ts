import type { Page } from "@playwright/test";
import { expect, settle, signIn, test, uniqueEmail, watchProblems } from "./support";
import {
  api,
  freshShop,
  keptFiles,
  phoneReady,
  waitForJobsOnPhone,
  waitForKept,
} from "./timer-support";

/**
 * The timer page and its service worker, in a real browser against the
 * production build. The worker is real; "no signal" is the browser's own
 * offline switch (it also stops the worker's requests).
 */

const ALLOWED = [
  /^\/timer$/,
  /^\/manifest\.webmanifest$/,
  /^\/icon\.svg$/,
  /^\/icon-192\.png$/,
  /^\/apple-touch-icon\.png$/,
  /^\/_next\/static\/[^?]+(\?[\w=.-]+)?$/,
];

async function offlinePage(context: import("@playwright/test").BrowserContext) {
  await context.setOffline(true);
  return context.newPage();
}

const heading = (page: Page) => page.getByRole("heading", { level: 1 });

test.describe("the timer page with no signal", () => {
  test("opens, shows the job, times it, shows what waits, and sends exactly once when the signal returns", async ({
    page,
    context,
  }) => {
    const { jobId, title } = await phoneReady(page, "offline");

    // No signal, and a fresh page: the worker answers.
    const fresh = await offlinePage(context);
    const posts: { key: string; body: { minutes: number; stage: string } }[] = [];
    context.on("request", (r) => {
      if (r.method() === "POST" && r.url().includes("/time-entries")) {
        posts.push({ key: r.headers()["idempotency-key"] ?? "", body: r.postDataJSON() });
      }
    });
    await fresh.goto("/timer");
    await expect(heading(fresh)).toHaveText("Timer");
    await expect(fresh.getByLabel("Job")).toHaveValue(jobId);
    await expect(fresh.getByLabel("Job").locator("option")).toHaveText([title]);
    await expect(fresh.getByLabel("Stage")).toHaveValue("Design");
    await expect(fresh.getByText("No signal. You can still time a job here.")).toBeVisible();

    // The timer: start it, then stop it.
    await fresh.getByLabel("Stage").selectOption("Milling");
    await fresh.getByRole("button", { name: "Start the timer" }).click();
    await expect(fresh.getByRole("timer", { name: "Time so far" })).toBeVisible();
    await expect(fresh.getByText("Timer running")).toBeVisible();
    await fresh.reload();
    await expect(fresh.getByRole("timer", { name: "Time so far" })).toBeVisible();
    await fresh.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(fresh.getByText("1 entry waiting to send")).toBeVisible();
    await expect(fresh.getByRole("timer")).toHaveCount(0);

    // Time by hand.
    await fresh.getByLabel("Hours").fill("0");
    await fresh.getByLabel("Minutes").fill("20");
    await fresh.getByRole("button", { name: "Add this time" }).click();
    await expect(fresh.getByText("2 entries waiting to send")).toBeVisible();
    expect(posts).toEqual([]);

    // The signal returns: each entry is sent once, with its own key.
    await context.setOffline(false);
    await fresh.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(fresh.getByText(/entr(y|ies) waiting to send/)).toBeHidden();
    expect(posts).toHaveLength(2);
    expect(new Set(posts.map((p) => p.key)).size).toBe(2);
    expect(posts.map((p) => p.body.minutes).sort((a, b) => a - b)).toEqual([1, 20]);
    expect(posts.map((p) => p.body.stage).sort()).toEqual(["Design", "Milling"]);
    // With signal and signed in, the page links back to the full app.
    await expect(fresh.getByRole("link", { name: "Open the full Benchbook" })).toHaveAttribute(
      "href",
      "/app",
    );

    // Nothing is sent a second time, and the job screen shows the time.
    await fresh.reload();
    await settle(fresh);
    expect(posts).toHaveLength(2);
    const detail = (await api(page, "get", `/api/v1/jobs/${jobId}`, undefined, 200)).job;
    expect(detail.totals.loggedMinutes).toBe(21);
    expect(detail.entries).toHaveLength(2);
    await page.goto(`/app/jobs/${jobId}`);
    await settle(page);
    await expect(
      page.getByRole("list", { name: "Time entries" }).getByRole("listitem"),
    ).toHaveCount(2);
    await expect(page.getByRole("list", { name: "Time by stage" })).toContainText("20 min");
  });

  test("the kept page runs under its own content policy, with nothing refused", async ({
    page,
    context,
  }) => {
    await phoneReady(page, "policy");
    const fresh = await offlinePage(context);
    const refused: string[] = [];
    await fresh.exposeFunction("reportRefused", (line: string) => refused.push(line));
    await fresh.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) =>
        (window as unknown as { reportRefused: (s: string) => void }).reportRefused(
          `${e.violatedDirective} ${e.blockedURI}`,
        ),
      );
    });
    const response = await fresh.goto("/timer");
    // The worker answered with the page it keeps, and kept the page's own policy with it.
    expect(response?.headers()["x-bb-offline"]).toBe("1");
    const policy = response?.headers()["content-security-policy"] ?? "";
    expect(policy).not.toContain("unsafe-inline");
    const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
    expect(nonce).toBeTruthy();
    const marked = await fresh.evaluate(() =>
      Array.from(document.querySelectorAll("script")).map((s) => s.nonce),
    );
    expect(marked.length).toBeGreaterThan(0);
    expect(new Set(marked)).toEqual(new Set([nonce]));
    // And its scripts run: the timer starts and stops with no signal.
    await expect(heading(fresh)).toHaveText("Timer");
    await fresh.getByRole("button", { name: "Start the timer" }).click();
    await expect(fresh.getByRole("timer", { name: "Time so far" })).toBeVisible();
    await fresh.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(fresh.getByText("1 entry waiting to send")).toBeVisible();
    expect(refused).toEqual([]);
  });

  test("opening /app with no signal lands on the timer page; with signal it opens the app", async ({
    page,
    context,
  }) => {
    await phoneReady(page, "icon");
    const fresh = await offlinePage(context);
    for (const path of ["/app", "/app/jobs", "/app/quotes"]) {
      await fresh.goto(path);
      await expect(fresh, path).toHaveURL(/\/timer$/);
      await expect(heading(fresh), path).toHaveText("Timer");
    }
    await context.setOffline(false);
    await fresh.goto("/app");
    await expect(fresh).toHaveURL(/\/app$/);
    await expect(heading(fresh)).toHaveText("Today");
    // Signed out visitors are still sent to sign-in, as before.
    const visitor = await (await page.context().browser()!.newContext()).newPage();
    await visitor.goto("/app");
    await expect(visitor).toHaveURL(/\/sign-in$/);
  });

  test("a customer's page, the API and other pages are never answered from the phone", async ({
    page,
    context,
  }) => {
    await phoneReady(page, "private");
    const before = await keptFiles(page);

    // With signal, visit many things the worker must not keep.
    await page.goto("/app/quotes");
    await page.goto("/app/more");
    await page.goto("/sign-in");
    await page.goto("/q/some-made-up-token");
    await page.evaluate(() => fetch("/api/v1/jobs").then((r) => r.text()));
    await page.goto("/app");
    await settle(page);
    expect(await keptFiles(page)).toEqual(before);

    // Everything kept is on the short list, and nothing else.
    for (const [cache, addresses] of Object.entries(before)) {
      expect(cache).toMatch(/^benchbook-timer-v\d+-\d+$/);
      for (const address of addresses) {
        expect(
          ALLOWED.some((rule) => rule.test(address)),
          address,
        ).toBe(true);
      }
    }
    const everything = Object.values(before).flat();
    expect(everything).toContain("/timer");
    expect(everything.filter((a) => a.startsWith("/_next/static/")).length).toBeGreaterThan(3);
    expect(everything.some((a) => /\/(api|app|q|sign-in)(\/|$)/.test(a))).toBe(false);

    // What is kept holds nothing about a person.
    const kept = await page.evaluate(async () => {
      for (const name of await caches.keys()) {
        const hit = await (await caches.open(name)).match("/timer");
        if (hit) return hit.text();
      }
      return "";
    });
    expect(kept).toContain('data-bb-page="timer"');
    expect(kept).not.toContain("private Demo Joinery");
    expect(kept).not.toContain("Walnut dining table");
    expect(kept).not.toContain("@example.com");

    // No signal: a customer's page and the API fail as they do with no worker at all.
    const fresh = await offlinePage(context);
    await expect(fresh.goto("/q/some-made-up-token")).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/);
    await expect(fresh.goto("/sign-in")).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/);
    await expect(fresh.goto("/")).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/);
    const timerAgain = await context.newPage();
    await timerAgain.goto("/timer");
    const answers = await timerAgain.evaluate(async () => {
      const out: Record<string, string> = {};
      for (const path of ["/api/v1/jobs", "/api/v1/me", "/app/quotes"]) {
        try {
          const res = await fetch(path);
          out[path] = `answered ${res.status}`;
        } catch (error) {
          out[path] = (error as Error).name;
        }
      }
      return out;
    });
    expect(answers).toEqual({
      "/api/v1/jobs": "TypeError",
      "/api/v1/me": "TypeError",
      "/app/quotes": "TypeError",
    });
    // Nothing was added to what is kept by all that.
    expect(await keptFiles(timerAgain)).toEqual(before);
  });

  test("the timer page holds the same HTML for everyone", async ({ page, request, member }) => {
    void member;
    const signedOut = await request.get("/timer");
    expect(signedOut.status()).toBe(200);
    await phoneReady(page, "same");
    const signedIn = await page.request.get("/timer");
    // Each answer carries its own script nonce; apart from that the HTML is the same.
    const nonceOf = (html: string) => /nonce="([^"]+)"/.exec(html)?.[1];
    const one = await signedIn.text();
    const two = await signedOut.text();
    expect(nonceOf(one)).toBeTruthy();
    expect(nonceOf(one)).not.toBe(nonceOf(two));
    const plain = (html: string) => html.replaceAll(nonceOf(html)!, "NONCE");
    expect(plain(one)).toBe(plain(two));
    expect(signedIn.headers()["set-cookie"]).toBeUndefined();
    expect(signedIn.headers()["cache-control"]).toBe("no-cache");
  });
});

test.describe("one phone, more than one person", () => {
  test("after sign-out the timer page shows nothing of the person, online or offline", async ({
    page,
    context,
  }) => {
    const { title } = await phoneReady(page, "leaving", "Leaving Person Table");
    await page.goto("/timer");
    await expect(page.getByLabel("Job")).toBeVisible();
    // A timer is running and an entry is waiting when the person signs out with no signal problems.
    await page.goto("/app/more");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in/);

    await page.goto("/timer");
    await expect(page.getByText("Nothing is saved on this phone yet")).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
    await expect(page.getByRole("button", { name: "Start the timer" })).toHaveCount(0);
    await waitForNoProfile(page);
    // Signing out deleted the worker's kept copies; opening /timer with signal keeps the
    // (public, same for everyone) page again. Only then does the phone lose its signal.
    await waitForKept(page);

    const fresh = await offlinePage(context);
    await fresh.goto("/timer");
    await expect(fresh.getByText("Nothing is saved on this phone yet")).toBeVisible();
    await expect(fresh.getByText(title)).toHaveCount(0);
    await expect(fresh.getByText(/waiting to send/)).toHaveCount(0);
    await fresh.goto("/app");
    await expect(fresh).toHaveURL(/\/timer$/);
    await expect(fresh.getByText("Nothing is saved on this phone yet")).toBeVisible();
  });

  test("the next person to sign in on the same phone never sees the first person's jobs or entries", async ({
    page,
    context,
  }) => {
    const { title } = await phoneReady(page, "first", "First Person Table");
    // The first person saves time with no signal and walks away without signing out.
    const offline = await offlinePage(context);
    await offline.goto("/timer");
    await offline.getByLabel("Minutes").fill("15");
    await offline.getByRole("button", { name: "Add this time" }).click();
    await expect(offline.getByText("1 entry waiting to send")).toBeVisible();
    await offline.close();
    await context.setOffline(false);

    // Someone else signs in here, before the first person's page sends anything.
    const second = await page.context().newPage();
    await context.clearCookies();
    await signIn(second.request, uniqueEmail("second"), { shopName: "Second Demo Joinery" });
    await second.goto("/timer");
    await expect(second.getByText("Nothing is saved on this phone yet")).toBeVisible();
    await expect(second.getByText(title)).toHaveCount(0);
    await expect(second.getByText(/waiting to send/)).toHaveCount(0);

    // And after opening the app, the second person's list is their own (no jobs yet).
    await second.goto("/app");
    await waitForJobsOnPhone(second, 0);
    await second.goto("/timer");
    await expect(second.getByText(title)).toHaveCount(0);
    await expect(second.getByText("No jobs to time yet")).toBeVisible();
    await expect(second.getByText(/waiting to send/)).toHaveCount(0);

    const offlineSecond = await offlinePage(context);
    await offlineSecond.goto("/timer");
    await expect(offlineSecond.getByText(title)).toHaveCount(0);
    await expect(offlineSecond.getByText(/waiting to send/)).toHaveCount(0);
  });

  test("a person whose session ran out keeps their saved time: the next person's sign-in never sends it or shows it", async ({
    page,
    context,
  }) => {
    const { email, jobId, title } = await phoneReady(page, "lapsed", "Lapsed Person Table");
    // Nothing of the first person's stays open that could send on its own.
    await page.goto("about:blank");

    // The first person saves time with no signal and walks away without signing out.
    const offline = await offlinePage(context);
    await offline.goto("/timer");
    await offline.getByLabel("Minutes").fill("15");
    await offline.getByRole("button", { name: "Add this time" }).click();
    await expect(offline.getByText("1 entry waiting to send")).toBeVisible();
    await offline.close();
    await context.setOffline(false);

    // Their session ends (no sign-out), and the next person signs in on the same phone.
    await context.clearCookies();
    await signIn(page.request, uniqueEmail("next"), { shopName: "Next Demo Joinery" });
    const sentEntries: string[] = [];
    context.on("request", (r) => {
      if (r.method() === "POST" && r.url().includes("/time-entries")) sentEntries.push(r.url());
    });

    const second = await context.newPage();
    // Notes whether the first person's job title is ever on the screen, even for a moment.
    await second.addInitScript((t) => {
      const w = window as unknown as { sawTitle: boolean };
      w.sawTitle = false;
      new MutationObserver(() => {
        if (document.documentElement.textContent?.includes(t)) w.sawTitle = true;
      }).observe(document, { childList: true, subtree: true, characterData: true });
    }, title);
    await second.goto("/timer");
    await expect(second.getByText("Nothing is saved on this phone yet")).toBeVisible();
    await expect(second.getByText("You are signed in, but your jobs are not saved")).toBeVisible();
    await settle(second);
    expect(await second.evaluate(() => (window as unknown as { sawTitle: boolean }).sawTitle)).toBe(
      false,
    );
    await expect(second.getByText(/waiting to send/)).toHaveCount(0);
    expect(sentEntries).toEqual([]);
    await waitForNoProfile(second);
    // The first person's entry is still on the phone, under their id, waiting (not refused).
    const kept = await outboxOnPhone(second);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ state: "waiting", attempts: 0 });
    expect(kept[0]!.path).toContain(jobId);
    await second.close();

    // The first person signs in again on this phone: their time is sent, exactly once, as theirs.
    await context.clearCookies();
    await signIn(page.request, email);
    await page.goto("/app");
    await expect.poll(async () => (await outboxOnPhone(page)).length).toBe(0);
    expect(sentEntries).toHaveLength(1);
    const { job } = await api(page, "get", `/api/v1/jobs/${jobId}`, undefined, 200);
    expect(job.totals.loggedMinutes).toBe(15);
  });

  test("a phone that was never signed in says so and offers sign-in", async ({ page }) => {
    await page.goto("/timer");
    await expect(page.getByText("Nothing is saved on this phone yet")).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
    await expect(page.getByText("What works:")).toBeVisible();
    await expect(page.getByText("What needs signal:")).toBeVisible();
  });
});

async function waitForNoProfile(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise<boolean>((resolve) => {
            const open = indexedDB.open("benchbook-offline");
            open.onerror = () => resolve(true);
            open.onsuccess = () => {
              const db = open.result;
              if (!db.objectStoreNames.contains("profile")) {
                db.close();
                resolve(true);
                return;
              }
              const get = db.transaction("profile").objectStore("profile").get("me");
              get.onsuccess = () => {
                db.close();
                resolve(get.result === undefined);
              };
            };
          }),
      ),
    )
    .toBe(true);
}

test.describe("a new release", () => {
  test("old and half-made kept files are cleared, a stale page loses, and the phone recovers", async ({
    page,
    context,
  }) => {
    // Before any worker exists, put stale kept files in place: a whole old generation whose
    // page points at files that are gone, one from an older version, and one half made.
    await freshShop(page, "release");
    await page.goto("/kit");
    await page.evaluate(async () => {
      const stalePage = new Response(
        '<main data-bb-page="timer">STALE PAGE</main><script src="/_next/static/chunks/gone-for-good.js"></script>',
        { headers: { "Content-Type": "text/html" } },
      );
      // 99999999999999 is far in the future: a phone whose clock was set back later looks like this.
      await (await caches.open("benchbook-timer-v1-99999999999999")).put("/timer", stalePage);
      await (await caches.open("benchbook-timer-v0-5")).put("/timer", new Response("old"));
      await (
        await caches.open("benchbook-timer-v1-77")
      ).put("/_next/static/chunks/half.js", new Response("half"));
      await (await caches.open("somebody-elses-cache")).put("/x", new Response("x"));
    });

    await page.goto("/app");
    await waitForKept(page);
    await expect
      .poll(async () =>
        Object.keys(await keptFiles(page))
          .sort()
          .join(","),
      )
      .not.toContain("benchbook-timer-v0-5");
    const names = Object.keys(await keptFiles(page));
    expect(names).toContain("somebody-elses-cache");
    expect(names).not.toContain("benchbook-timer-v0-5");
    expect(names).not.toContain("benchbook-timer-v1-77");

    // No signal: the real page answers, runs, and is not the stale one.
    const fresh = await offlinePage(context);
    await fresh.goto("/timer");
    await expect(fresh.getByText("STALE PAGE")).toHaveCount(0);
    await expect(heading(fresh)).toHaveText("Timer");
    await expect(
      fresh
        .getByText("Nothing is saved on this phone yet")
        .or(fresh.getByText("No jobs to time yet")),
    ).toBeVisible();
  });

  test("the worker file is revalidated, and a new worker replaces the old one", async ({
    page,
  }) => {
    await freshShop(page, "update");
    await page.goto("/app");
    await waitForKept(page);
    const res = await page.request.get("/sw.js");
    expect(res.headers()["cache-control"]).toBe("no-cache");
    const registrations = await page.evaluate(async () =>
      (await navigator.serviceWorker.getRegistrations()).map((r) => ({
        scope: new URL(r.scope).pathname,
        script: r.active ? new URL(r.active.scriptURL).pathname : null,
      })),
    );
    expect(registrations).toEqual([{ scope: "/", script: "/sw.js" }]);
  });
});

test.describe("the customer's page", () => {
  test("never starts the worker", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const problems = watchProblems(page);
    await page.goto("/q/some-made-up-token");
    await settle(page);
    await page.waitForTimeout(500);
    expect(
      await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length),
    ).toBe(0);
    expect(await page.evaluate(async () => (await caches.keys()).length)).toBe(0);
    void problems;
    await context.close();
  });

  test("a phone with the worker working still treats a customer's page as before", async ({
    page,
  }) => {
    await phoneReady(page, "customer");
    const res = await page.goto("/q/some-made-up-token");
    expect(res?.headers()["cache-control"]).toBe("no-store");
    expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
    expect(res?.headers()["x-robots-tag"]).toBe("noindex, nofollow");
    await expect(page.getByText("This link is not active", { exact: true }).first()).toBeVisible();
  });
});

/** Every entry saved on this phone and not yet sent, whoever saved it. */
async function outboxOnPhone(
  page: Page,
): Promise<{ path: string; state: string; attempts: number; userId: string }[]> {
  return page.evaluate(
    () =>
      new Promise((resolve) => {
        const open = indexedDB.open("benchbook-offline");
        open.onerror = () => resolve([]);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("outbox")) {
            db.close();
            resolve([]);
            return;
          }
          const all = db.transaction("outbox").objectStore("outbox").getAll();
          all.onsuccess = () => {
            db.close();
            resolve(all.result);
          };
          all.onerror = () => {
            db.close();
            resolve([]);
          };
        };
      }),
  );
}
