// A tiny static server for prototype/dist, used by the browser tests.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "dist");
const port = Number(process.env.PORT ?? 3210);
const types = { ".html": "text/html; charset=utf-8", ".json": "application/json" };

createServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  const name = path === "/" ? "index.html" : path.replace(/^\/+/, "");
  if (name.includes("..") || !/^[\w.-]+$/.test(name)) {
    res.writeHead(404).end("Not found");
    return;
  }
  try {
    const body = await readFile(join(root, name));
    const ext = name.slice(name.lastIndexOf("."));
    res.writeHead(200, {
      "content-type": types[ext] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(body);
  } catch {
    res.writeHead(404).end("Not found");
  }
}).listen(port, "127.0.0.1", () =>
  console.log(`prototype: serving dist on http://127.0.0.1:${port}`),
);
