import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The content policy on every page allows only the stylesheets we ship and
 * styles marked with the page's nonce (src/lib/security-headers.ts). A style
 * attribute in the page's first HTML has no nonce, so the browser refuses it:
 * a bar drawn with style={{ width }} shows empty. Screens put looks in a
 * stylesheet, and a size that comes from data in an attribute (an SVG width)
 * or a class.
 */

const SRC = join(__dirname, "..", "..", "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(tsx|ts)$/.test(entry.name) ? [path] : [];
  });
}

describe("screens work under the content policy", () => {
  it("no screen sets a style attribute, which the policy would refuse", () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(50);
    const found = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, i) =>
          /\bstyle=|dangerouslySetInnerHTML/.test(line)
            ? [`${relative(SRC, file)}:${i + 1}: ${line.trim()}`]
            : [],
        ),
    );
    expect(found).toEqual([]);
  });
});
