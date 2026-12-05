// Builds prototype/dist/benchbook.html: one file with the styles, the app code
// and the pricing engine all inline. Nothing is loaded from a script host.
//
// It also writes dist/index.html: the same file inside the same skeleton the
// platform wraps around an artifact page, so tests can open it locally.
import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "dist");

export const FONT_LINK =
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Baloo+2:wght@600;700;800&family=Nunito+Sans:wght@400;600;700;800&display=swap">';

export const SKELETON_HEAD =
  '<!doctype html><html><head><meta charset="utf8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>:root{color-scheme:light;padding:env(safe-area-inset-top,0px) 0 env(safe-area-inset-bottom,0px)}body{margin:0;font:14px system-ui,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style></head><body>';
export const SKELETON_TAIL = "</body></html>";

/** Keeps text inside a <script> or <style> from ending it early. */
function safeInline(text, tag) {
  return text.replace(new RegExp(`</${tag}`, "gi"), `<\\/${tag}`).replace(/<!--/g, "<\\!--");
}

export async function buildPage() {
  const result = await build({
    entryPoints: [join(here, "src/main.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "none",
    logLevel: "silent",
  });
  const js = result.outputFiles[0].text;
  const css = await readFile(join(here, "src/styles.css"), "utf8");
  const shell = await readFile(join(here, "src/shell.html"), "utf8");
  const page = [
    "<title>Benchbook</title>",
    '<meta name="claude:viewport-fit-sides" content="cover">',
    `<style>\n${safeInline(css, "style")}</style>`,
    FONT_LINK,
    shell.trim(),
    `<script type="module">\n${safeInline(js, "script")}</script>`,
    "",
  ].join("\n");
  return page;
}

export function wrap(page) {
  return SKELETON_HEAD + page + SKELETON_TAIL;
}

export async function main() {
  const page = await buildPage();
  await mkdir(dist, { recursive: true });
  await writeFile(join(dist, "benchbook.html"), page);
  await writeFile(join(dist, "index.html"), wrap(page));
  const kb = (Buffer.byteLength(page) / 1024).toFixed(0);
  console.log(`prototype: wrote dist/benchbook.html (${kb} KB) and dist/index.html`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
