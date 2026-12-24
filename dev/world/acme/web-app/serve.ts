// The page and its scripts, without a build step.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { join, normalize } from "node:path";

const TYPES: Record<string, string> = { html: "text/html", css: "text/css", ts: "text/javascript" };
const port = Number(process.env.PORT ?? 3000);

createServer((req, res) => {
  const path = normalize(new URL(req.url ?? "/", "http://x").pathname);
  const file = path === "/" ? "index.html" : path.slice(1);
  const type = TYPES[file.split(".").at(-1) ?? ""];
  try {
    if (!type || file.startsWith("..")) throw new Error("not a page");
    const text = readFileSync(join(import.meta.dirname, file), "utf8");
    res.writeHead(200, { "content-type": type }).end(file.endsWith(".ts") ? stripTypeScriptTypes(text) : text);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" }).end("There is no such page.");
  }
}).listen(port, "127.0.0.1", () => console.log(`web-app on http://127.0.0.1:${port}`));
