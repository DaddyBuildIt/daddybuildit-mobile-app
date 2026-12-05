// Draws the PNG icons from public/icon.svg using the browser Playwright already has.
// Run from apps/web: node scripts/make-icons.mjs
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";

const svg = readFileSync(new URL("../public/icon.svg", import.meta.url), "utf8");
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
});

async function render(file, size, { bleed = false } = {}) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  // A full-bleed square (no rounded corners) for the home screen and maskable icons.
  const art = bleed
    ? svg
        .replace('rx="14"', 'rx="0"')
        .replace(/<path/, '<g transform="translate(6.4 6.4) scale(0.8)"><path')
        .replace("</svg>", "</g></svg>")
    : svg;
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${art}`,
  );
  await page.screenshot({
    path: new URL(`../public/${file}`, import.meta.url).pathname,
    omitBackground: !bleed,
  });
  await page.close();
}

await render("icon-192.png", 192);
await render("icon-512.png", 512);
await render("icon-maskable-512.png", 512, { bleed: true });
await render("apple-touch-icon.png", 180, { bleed: true });
await browser.close();
