import { readFile } from "node:fs/promises";
import { extname, join, sep } from "node:path";
import type { Hono } from "hono";
import { originGuard } from "./ws/origin.ts";

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".svg": "image/svg+xml", ".png": "image/png", ".wasm": "application/wasm", ".json": "application/json", ".map": "application/json" };

/** The built page, where no Vite stands in front: in the Mac app. Call it last, it answers for every other address. */
export function registerPage(app: Hono, folder: string, port: () => number): void {
  app.get("*", originGuard(port), async (c) => {
    const read = (path: string) => readFile(path).catch(() => null);
    let path = "/";
    try {
      path = decodeURIComponent(c.req.path);
    } catch {
      // No address of ours.
    }
    const file = join(folder, path);
    const type = TYPES[extname(file)];
    const found = type !== undefined && file.startsWith(folder + sep) ? await read(file) : null;
    // An address of the page itself, like /chat/…, is read by the page. A file that is not there is not one.
    if (found === null && (path.startsWith("/assets/") || path.startsWith("/api/") || path.startsWith("/ws"))) return c.text("There is nothing here.", 404);
    const body = found ?? (await read(join(folder, "index.html")));
    if (body === null) return c.text("A part of Z7 Code is missing. Build the app again.", 500);
    return c.body(new Uint8Array(body), 200, {
      "content-type": found === null ? TYPES[".html"]! : type!,
      "x-content-type-options": "nosniff",
      // As in vite.config.ts: a page of a repo could lay the app under its own buttons.
      "content-security-policy": "frame-ancestors 'none'",
      // Names in /assets change with what is in them.
      "cache-control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    });
  });
}
