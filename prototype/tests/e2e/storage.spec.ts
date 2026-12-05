import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { goTo, noNetwork, watchProblems } from "./support";

/**
 * A stand-in for the platform's window.claude. Its database lives on the test
 * side (so it survives a page reload), follows the call shapes in db.d.ts, and
 * answers use() only after a delay, as the real one does.
 */
async function installPlatform(page: Page, opts: { db?: boolean; delayMs?: number } = {}) {
  const store = new Map<string, string>();
  const writes: string[] = [];
  const saved: { filename: string; data: string }[] = [];
  await page.exposeFunction("__dbGet", (path: string) => store.get(path) ?? null);
  await page.exposeFunction("__dbSet", (path: string, body: string) => {
    store.set(path, body);
    writes.push(path);
  });
  await page.exposeFunction("__dbDelete", (path: string) => void store.delete(path));
  await page.exposeFunction("__dbList", (path: string) =>
    [...store.entries()].filter(
      ([k]) => k.startsWith(path + "/") && !k.slice(path.length + 1).includes("/"),
    ),
  );
  await page.exposeFunction(
    "__saved",
    (filename: string, data: string) => void saved.push({ filename, data }),
  );
  await page.addInitScript(
    ({ withDb, delayMs }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as unknown as Record<string, any>;
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const segs = (p: string) => p.split("/").length;
      const ns: Record<string, unknown> = {
        db: {
          doc(path: string) {
            if (segs(path) % 2 !== 0)
              throw new TypeError("a document path needs an even number of segments");
            return {
              async get() {
                const v = await w.__dbGet(path);
                return {
                  id: path.split("/").pop(),
                  exists: v !== null,
                  data: () => (v === null ? undefined : JSON.parse(v)),
                };
              },
              async set(body: unknown) {
                await w.__dbSet(path, JSON.stringify(body));
              },
              async delete() {
                await w.__dbDelete(path);
              },
            };
          },
          collection(path: string) {
            if (segs(path) % 2 !== 1)
              throw new TypeError("a collection path needs an odd number of segments");
            return {
              async get() {
                const list: [string, string][] = await w.__dbList(path);
                return {
                  docs: list.map(([p, v]) => ({
                    id: p.split("/").pop(),
                    exists: true,
                    data: () => JSON.parse(v),
                  })),
                };
              },
            };
          },
        },
        user: { id: async () => "u_test" },
        downloads: {
          async save(req: { filename: string; data: string }) {
            await w.__saved(req.filename, req.data);
            return { status: "saved" };
          },
        },
      };
      if (!withDb) ns.db = null;
      w.claude = {
        use: async (name: string) => {
          await wait(delayMs);
          return (ns[name] as unknown) ?? null;
        },
      };
    },
    { withDb: opts.db ?? true, delayMs: opts.delayMs ?? 700 },
  );
  return { store, writes, saved };
}

test("data lands under data/users/<id>/ and comes back after local storage is cleared", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await noNetwork(page);
  const problems = watchProblems(page);
  const platform = await installPlatform(page);

  await page.goto("/");
  // The page works before the database answers.
  await page.locator("#welcome-setup").click();
  await page.locator("#rate-overhead").fill("1100");
  await page.locator("#rate-pay").fill("55000");
  await expect(page.locator("#rate-value")).toHaveText("$71.04");
  await page.locator("#rate-next").click();
  await page.locator("#q-name").fill("Stub quote");
  await page.locator("#q-add-labour").click();
  await page.locator("#q-l0-stage").selectOption("Joinery");
  await page.locator("#q-lock").click();
  await expect(page.locator("#q-status")).toHaveText("Locked, version 1");
  await page.locator("#q-approve").click();
  await page.locator("#q-start-job").click();
  await expect(page.locator("#timer-start")).toBeVisible();
  await page.locator("#timer-start").click();
  await expect(page.locator("#timer-clock")).toBeVisible();

  // Everything is saved, and only under the viewer's own subtree.
  await expect(page.locator("#save-state")).toHaveText("Saved", { timeout: 20_000 });
  const keys = [...platform.store.keys()];
  expect(keys.length).toBeGreaterThanOrEqual(4);
  for (const k of keys) expect(k.startsWith("data/users/u_test/shop"), k).toBe(true);
  expect(keys).toContain("data/users/u_test/shop");
  expect(keys).toContain("data/users/u_test/shop/misc/main");
  expect(keys.filter((k) => k.includes("/quotes/")).length).toBe(1);
  expect(keys.filter((k) => k.includes("/jobs/")).length).toBe(1);
  for (const body of platform.store.values()) expect(body.length).toBeLessThan(256 * 1024);
  const misc = JSON.parse(platform.store.get("data/users/u_test/shop/misc/main")!);
  expect(misc.timer.stage).toBe("Joinery");

  // Clear this phone's own storage and reload: the database brings it all back.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  // The page opens empty, then the database answers and the running timer is back.
  await expect(page.locator("#timer-clock")).toBeVisible({ timeout: 20_000 });
  await goTo(page, "quotes");
  await expect(page.locator("#quotes-list")).toContainText("Stub quote");
  await goTo(page, "shoprate");
  await expect(page.locator("#rate-pay")).toHaveValue("55000");
  await expect(page.locator("#save-state")).toHaveText("Saved", { timeout: 20_000 });

  // A deletion reaches the database too.
  await goTo(page, "more");
  await page.locator("#more-delete-all").click();
  await page.locator("#dialog-type").fill("DELETE");
  await page.locator("#dialog-confirm").click();
  await expect(page.locator("#welcome-setup")).toBeVisible();
  await expect(page.locator("#save-state")).toHaveText("Saved", { timeout: 20_000 });
  expect(
    [...platform.store.keys()].filter((k) => k.includes("/quotes/") || k.includes("/jobs/")),
  ).toEqual([]);
  expect(problems).toEqual([]);
});

test("the export can be saved through the downloads capability", async ({ page }) => {
  await noNetwork(page);
  const platform = await installPlatform(page, { delayMs: 100 });
  await page.goto("/");
  await page.locator("#welcome-sample").click();
  await goTo(page, "export");
  await expect(page.locator("#export-save")).toBeVisible();
  await page.locator("#export-save").click();
  await expect.poll(() => platform.saved.length).toBe(1);
  expect(platform.saved[0]!.filename).toMatch(/^benchbook-export-\d{4}-\d{2}-\d{2}\.json$/);
  expect(JSON.parse(platform.saved[0]!.data).benchbook).toBe("export");
  await expect(page.locator("#export-copy")).toBeVisible();
  await expect(page.locator("#export-text")).toHaveAttribute("readonly", "");
});

test("when the database is not there the page says so calmly and still works", async ({ page }) => {
  await noNetwork(page);
  const problems = watchProblems(page);
  const platform = await installPlatform(page, { db: false, delayMs: 100 });
  await page.goto("/");
  await page.locator("#welcome-sample").click();
  await page.waitForTimeout(600);
  await expect(page.locator("#save-state")).toHaveText("Saved on this phone only");
  await goTo(page, "quotes");
  await expect(page.locator("#quotes-list")).toContainText("Oak bookshelf");
  expect(platform.store.size).toBe(0);
  expect(problems).toEqual([]);
});

test("the copy button falls back to selecting the text when the clipboard refuses", async ({
  page,
}) => {
  await noNetwork(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("denied")) },
      configurable: true,
    });
  });
  await page.goto("/");
  await page.locator("#welcome-sample").click();
  await goTo(page, "export");
  await page.locator("#export-copy").click();
  await expect(page.locator("#toast")).toContainText("selected");
  const selected = await page.evaluate(() => {
    const ta = document.getElementById("export-text") as HTMLTextAreaElement;
    return ta.selectionEnd - ta.selectionStart;
  });
  expect(selected).toBeGreaterThan(100);
});

test("the page keeps working when browser storage throws", async ({ page }) => {
  await noNetwork(page);
  const problems = watchProblems(page);
  await page.addInitScript(() => {
    const boom = () => {
      throw new Error("storage blocked");
    };
    Object.defineProperty(window, "localStorage", { get: boom, configurable: true });
  });
  await page.goto("/");
  await page.locator("#welcome-setup").click();
  await page.locator("#rate-overhead").fill("1100");
  await page.locator("#rate-pay").fill("55000");
  await expect(page.locator("#rate-value")).toHaveText("$71.04");
  expect(problems).toEqual([]);
});

/**
 * Data saved by the version before "Your numbers" (a file written by it, never
 * rewritten here) is put in the phone's storage before the page opens. The new
 * view shows it, and the storage is byte for byte what it was.
 */
test("data saved by the earlier version shows in Your numbers and is left untouched", async ({
  page,
}) => {
  const raw = readFileSync(join(process.cwd(), "tests/unit/fixtures/state-v1-real.json"), "utf8");
  await noNetwork(page);
  const problems = watchProblems(page);
  await page.addInitScript((text) => {
    if (!window.localStorage.getItem("bb.state.v1"))
      window.localStorage.setItem("bb.state.v1", text);
  }, raw);
  await page.goto("/");
  await expect(page.locator("#today-numbers")).toBeVisible();
  await page.locator("#today-numbers").click();
  await expect(page.locator("#page-title")).toHaveText("Your numbers");
  await expect(page.locator("#num-hour")).toContainText("Dining table");
  await expect(page.locator("#num-stages")).toContainText("Joinery");
  await expect(page.locator("#num-quotes")).toContainText("Waiting");
  // Nothing in this older save was lost: a lost count of 0, and 3 won of 3 is 100%.
  await expect(page.locator("#num-quotes .bb-num-figures")).toContainText("Lost");
  await expect(page.locator("#num-quotes .bb-num-figures")).toContainText("Win rate");
  await expect(page.locator("#num-quotes .bb-num-figures")).toContainText("Win rate100%");
  await expect(page.locator("#num-booked")).toContainText("6 hours");
  await expect(page.locator("#num-rate")).toContainText("Not enough yet");
  const stored = await page.evaluate(() => window.localStorage.getItem("bb.state.v1"));
  expect(stored).toBe(raw);
  expect(problems).toEqual([]);
});

test("Your numbers is reached from Today and More, shows empty sections, and links on", async ({
  page,
}) => {
  await noNetwork(page);
  await page.goto("/");
  await page.locator("#welcome-sample").click();
  await goTo(page, "more");
  await page.locator("#more-numbers").click();
  await expect(page.locator("#page-title")).toHaveText("Your numbers");
  await expect(page.locator("#tab-more")).toHaveAttribute("aria-current", "page");
  await expect(page.locator("#num-stages")).toContainText("Joinery ran over the most");
  await page.locator("#num-stages a", { hasText: "See what your jobs taught you" }).click();
  await expect(page.locator("#page-title")).toBeVisible();
  expect(await page.evaluate(() => window.location.hash)).toBe("#suggestions");
  // A shop with a rate and nothing else: every section says what to do first.
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.goto("/");
  await page.locator("#welcome-setup").click();
  await goTo(page, "numbers");
  for (const id of ["num-hour", "num-stages", "num-quotes", "num-booked"]) {
    await expect(page.locator(`#${id} a.bb-btn`)).toBeVisible();
  }
  await expect(page.locator("#num-rate")).toContainText("Set your shop rate first");
});
