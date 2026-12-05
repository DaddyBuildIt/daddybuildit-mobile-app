import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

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

const PORT = 3200;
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
    command: "npm run build && npm run start",
    url: `${baseURL}/api/v1/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
    env: { NEXT_TELEMETRY_DISABLED: "1" },
  },
});
