import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { buildPage, wrap } from "../../build.mjs";
import { parseHash } from "../../src/app";
import { newId, isId } from "../../src/util";

let page = "";
beforeAll(async () => {
  page = await buildPage();
});

describe("the artifact page contract", () => {
  it("starts with the title, the viewport meta and the style, and has no document tags", () => {
    expect(
      page.startsWith(
        '<title>Benchbook</title>\n<meta name="claude:viewport-fit-sides" content="cover">\n<style>',
      ),
    ).toBe(true);
    expect(page).not.toMatch(/<!doctype|<html|<head|<body/i);
    expect((page.match(/<title>/g) ?? []).length).toBe(1);
  });

  it("is one script, with nothing loaded from a script host", () => {
    expect((page.match(/<script/g) ?? []).length).toBe(1);
    expect(page).not.toMatch(/<script[^>]*\ssrc=/i);
    expect(page).not.toMatch(/<iframe|<a[^>]*\sdownload|mailto:|tel:/i);
    const hosts = new Set([...page.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1]));
    expect([...hosts]).toEqual(["fonts.googleapis.com"]);
  });

  it("never calls alert, confirm, prompt or print", () => {
    expect(page).not.toMatch(/(?<![.\w$])(alert|confirm|prompt)\s*\(/);
    expect(page).not.toMatch(/window\.(alert|confirm|prompt|print)\b|\.print\(\)/);
  });

  it("has no em or en dashes anywhere, in the page or in the source", () => {
    expect(page).not.toMatch(/[–—]/);
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? walk(p) : [p];
      });
    for (const file of walk(join(__dirname, "../../src"))) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/[–—]/);
    }
  });

  it("wraps in the platform skeleton for local tests", () => {
    const wrapped = wrap(page);
    expect(wrapped.startsWith("<!doctype html><html><head>")).toBe(true);
    expect(wrapped).toContain("viewport-fit=cover");
    expect(wrapped.endsWith("</body></html>")).toBe(true);
  });
});

describe("theme and look", () => {
  const css = readFileSync(join(__dirname, "../../src/styles.css"), "utf8");
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");

  it("defines the tokens on :root and redefines them for dark in both places", () => {
    expect(bare).toMatch(/:root \{\s*color-scheme: light;/);
    expect(bare).toContain(
      '@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"]) {',
    );
    expect(bare).toContain(':root[data-theme="dark"] {');
    expect((bare.match(/color-scheme: dark;/g) ?? []).length).toBe(2);
    expect(bare).toMatch(/body \{[^}]*background: var\(--bg\);[^}]*color: var\(--ink\);/);
  });

  it("has no colour literal outside token definitions", () => {
    const declarations = [...bare.matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/g)];
    for (const [, prop, value] of declarations) {
      if (prop!.startsWith("--")) continue;
      expect(value, `${prop}: ${value}`).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
      if (/color|background|border|outline|shadow|fill|stroke/.test(prop!)) {
        expect(value, `${prop}: ${value}`).not.toMatch(
          /\b(white|black|red|green|blue|gray|grey|orange|yellow)\b/,
        );
      }
    }
  });

  it("uses the safe-area gutter, never 100vh, and respects reduced motion", () => {
    expect(bare).toMatch(/padding-left: max\(16px, env\(safe-area-inset-left, 0px\)\)/);
    expect(bare).toMatch(/padding-right: max\(16px, env\(safe-area-inset-right, 0px\)\)/);
    expect(bare).toContain("padding-block:");
    expect(bare).not.toMatch(/100vh/);
    expect(bare).toMatch(/html,\s*body \{\s*height: 100%;/);
    expect(bare).toContain("prefers-reduced-motion: reduce");
    expect(bare).toMatch(
      /\.bb-tabs \{[^}]*bottom: 0;[^}]*calc\(4px \+ env\(safe-area-inset-bottom, 0px\)\)/s,
    );
  });

  it("gives every font a real fallback stack", () => {
    expect(bare).toMatch(
      /--font-display:\s*"Baloo 2", "Trebuchet MS", "Avenir Next", system-ui, sans-serif;/,
    );
    expect(bare).toMatch(/--font-body:\s*"Nunito Sans", system-ui/);
  });
});

describe("routing", () => {
  it("reads only plain #name and #name-id hashes", () => {
    expect(parseHash("#today")).toEqual({ name: "today", arg: "" });
    expect(parseHash("#quote-qabc123")).toEqual({ name: "quote", arg: "qabc123" });
    expect(parseHash("#/quotes")).toEqual({ name: "today", arg: "" });
    expect(parseHash("#key=value")).toEqual({ name: "today", arg: "" });
    expect(parseHash("")).toEqual({ name: "today", arg: "" });
  });

  it("never uses the reserved names", () => {
    const source = readFileSync(join(__dirname, "../../src/app.ts"), "utf8");
    const names = [...source.matchAll(/^\s{2}(\w+): "/gm)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(10);
    for (const n of names) {
      expect(["settings", "sidebar", "customize", "upgrade", "downloads"]).not.toContain(n);
      expect(n.startsWith("comment")).toBe(false);
    }
  });

  it("makes ids that are safe in a hash and in a database path", () => {
    for (let i = 0; i < 50; i++) {
      const id = newId(i % 2 ? "q" : "j");
      expect(isId(id)).toBe(true);
      expect(id).toMatch(/^[a-z0-9]+$/);
    }
  });
});
