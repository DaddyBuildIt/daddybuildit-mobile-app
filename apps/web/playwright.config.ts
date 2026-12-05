import { defineConfig } from "@playwright/test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Finding the browser. Playwright looks for the Chromium build that matches
 * the installed @playwright/test. On this machine a different build is
 * pre-installed (and we must not download one), so when the matching one is
 * missing we fall back to the pre-installed Chromium. Set
 * PLAYWRIGHT_CHROMIUM_PATH to force a specific browser.
 */
function chromiumPath(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_PATH) return process.env.PLAYWRIGHT_CHROMIUM_PATH;
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH ?? "/opt/pw-browsers";
  const fallback = `${root}/chromium`;
  // `playwright install` puts matching builds in folders named like chromium_headless_shell-1255.
  return existsSync(fallback) && !process.env.CI ? fallback : undefined;
}

/**
 * A fresh, empty database folder for each run. This file is read again by
 * every test worker, so the folder is made once and handed on in the
 * environment (workers do not start the server; only the first read matters).
 */
function freshDataDir(): string {
  if (!process.env.BB_E2E_DATA_DIR) {
    const dir = mkdtempSync(path.join(tmpdir(), "benchbook-e2e-"));
    process.env.BB_E2E_DATA_DIR = dir;
    // Removed when the run ends (after the server has stopped).
    process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  }
  return process.env.BB_E2E_DATA_DIR;
}

// 3200 unless BB_E2E_PORT says otherwise (for when another server already holds 3200).
const PORT = Number(process.env.BB_E2E_PORT ?? 3200);
const baseURL = `http://127.0.0.1:${PORT}`;
const executablePath = chromiumPath();

const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 2 : 0,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: [["list"]],
  use: {
    baseURL,
    trace: "off",
    screenshot: "off",
    video: "off",
    launchOptions: executablePath ? { executablePath } : undefined,
  },
  projects: [
    {
      name: "phone",
      use: {
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        userAgent: MOBILE_UA,
      },
    },
    {
      name: "phone-small",
      use: {
        viewport: { width: 320, height: 568 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        userAgent: MOBILE_UA,
      },
    },
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    // Builds the app, then serves the production build, which is what we test.
    command: `npm run build && npm run start -- --port ${PORT}`,
    url: `${baseURL}/api/v1/health`,
    // Never reuse a server: the tests need this run's settings and an empty database.
    reuseExistingServer: false,
    timeout: 240_000,
    env: {
      NEXT_TELEMETRY_DISABLED: "1",
      APP_URL: baseURL,
      // The test-only route that reads emailed codes. It works only on the in-process
      // database, so DATABASE_URL is cleared to be sure.
      BB_TEST_HOOKS: "1",
      DATABASE_URL: "",
      BB_DATA_DIR: freshDataDir(),
      // A made-up value for tests only; never used anywhere real.
      SESSION_SECRET: "browser-tests-only-session-secret-not-for-real-use",
      // Every test signs in from 127.0.0.1, so the per-address limits are raised for
      // this run only (allowed only on the in-process database). The limits themselves
      // are proven by the unit tests. The whole run signs in a few hundred times in
      // five minutes, and 20 times the limit stopped being enough at about 500 tests.
      RATE_LIMIT_SCALE: "100",
    },
  },
});
