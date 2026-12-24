import { randomBytes } from "node:crypto";
import { createReadStream, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, request, type Server, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { extname, join, sep } from "node:path";
import { Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { isSecretPath } from "../tools/guards.ts";
import { isHostAllowed } from "../ws/origin.ts";

// The page of a repo is shown through a small server of ours that stands before its own one:
// - it puts page.js in, so the user can point at something;
// - it takes away what forbids showing the page inside another page;
// - it leads nowhere but to that one server on this computer.
// The app and the page have different addresses, so the browser keeps them apart.

const SCRIPT = readFileSync(join(import.meta.dirname, "page.js"), "utf8");
const SCRIPT_PATH = "/__z7/page.js";
const MAX_HEAD = 256 * 1024;
const ONLY_US = "frame-ancestors http://127.0.0.1:* http://localhost:*";

/** Where the page comes from: the repo's own server, or a folder of files. */
export type Target = { host: string; port: number; /** The port it has outside of the preview. */ usual?: number | null; /** Programs that run beside it, by the port the page knows them at. Asked through the page's own address, they need not know it. */ others?: () => Map<number, { host: string; port: number }> } | { folder: string };

type Beside = { host: string; port: number; from: string; before: string };
const BESIDE = /^\/__z7\/at\/(\d+)(\/.*)?$/;

export interface Proxy {
  port: number;
  to(target: Target): void;
  close(): Promise<void>;
}

const page = (title: string, text: string, more = "") => `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>${title}</title><style>body{font:15px/1.5 system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;text-align:center;padding:24px;overflow-wrap:anywhere}</style>${more}<main><h1 style="font-size:18px">${title}</h1><p>${text}</p></main>`;
const escaped = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** The first port of these that is free, else any. */
export async function startProxy(ports: readonly number[]): Promise<Proxy> {
  let target: Target | null = null;
  let own = 0;
  const allowed = (req: IncomingMessage) => isHostAllowed(req.headers.host) && Number(new URL(`http://${req.headers.host}`).port || 80) === own;

  const server = createServer((req, res) => {
    if (!allowed(req)) return void res.writeHead(403, { "content-type": "text/plain" }).end("Not allowed.");
    if (req.url === SCRIPT_PATH) return void res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" }).end(SCRIPT.replace("[/* ports */]", JSON.stringify(target && "port" in target ? [target.port, target.usual ?? target.port] : [])).replace("[/* others */]", JSON.stringify(target && "port" in target ? [...(target.others?.().keys() ?? [])] : [])));
    if (!target) return notYet(req, res);
    if ("folder" in target) return sendFile(target.folder, req, res);
    pass(beside(target, req) ?? target, req, res);
  });
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    if (!allowed(req) || !target || "folder" in target) return void socket.destroy();
    const to = beside(target, req) ?? target;
    const up = connect(to.port, to.host);
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    const { headers } = forward(req, to);
    for (const [k, v] of Object.entries(headers)) for (const one of Array.isArray(v) ? v : [v]) if (one !== undefined) lines.push(`${k}: ${one}`);
    up.on("error", () => socket.destroy());
    up.on("close", () => socket.destroy());
    socket.on("close", () => up.destroy());
    up.on("connect", () => {
      up.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) up.write(head);
      up.pipe(socket).pipe(up);
    });
  });

  /** One of the others, when it is asked for; the request then has the address it has there. */
  function beside(page: Exclude<Target, { folder: string }>, req: IncomingMessage): Beside | null {
    const m = BESIDE.exec(req.url ?? "");
    const to = m && page.others?.().get(Number(m[1]));
    if (!to) return null;
    req.url = m[2] || "/";
    // It is asked by the page, from where the page is outside of the preview: that is what it lets in.
    return { ...to, from: `http://localhost:${page.usual ?? page.port}`, before: `/__z7/at/${m[1]}` };
  }

  function forward(req: IncomingMessage, to: { host: string; port: number; from?: string }): { headers: IncomingHttpHeaders; wantsPage: boolean } {
    const mine = [`http://127.0.0.1:${own}`, `http://localhost:${own}`];
    const theirs = to.from ?? `http://localhost:${to.port}`;
    const dest = req.headers["sec-fetch-dest"];
    const wantsPage = dest === "iframe" || dest === "document" || (dest === undefined && /text\/html/.test(req.headers.accept ?? ""));
    const headers: IncomingHttpHeaders = { ...req.headers, host: `localhost:${to.port}` };
    for (const key of ["origin", "referer"] as const) {
      const from = mine.find((m) => headers[key] === m || headers[key]?.startsWith(`${m}/`));
      if (from) headers[key] = theirs + headers[key]!.slice(from.length);
    }
    if (wantsPage) {
      headers["accept-encoding"] = "identity";
      // What is only known to be unchanged comes without anything to put our part in, and would be shown from before.
      delete headers["if-none-match"];
      delete headers["if-modified-since"];
    }
    return { headers, wantsPage };
  }

  function pass(to: { host: string; port: number } | Beside, req: IncomingMessage, res: ServerResponse): void {
    const { headers, wantsPage } = forward(req, to);
    const up = request({ host: to.host, port: to.port, method: req.method, path: req.url, headers }, (from) => {
      const out: Record<string, string | string[] | undefined> = { ...from.headers };
      delete out["x-frame-options"];
      const isPage = /^text\/html\b/i.test(from.headers["content-type"] ?? "");
      if (from.headers.location !== undefined) {
        const local = localPath(from.headers.location, [to.port, own]);
        if (local !== null) out.location = "before" in to && local.startsWith("/") ? to.before + local : local;
        else if (wantsPage) {
          from.resume();
          const url = escaped(from.headers.location);
          return void res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": ONLY_US }).end(page("This page leads out of this computer", `It goes on to ${url}. The preview only shows what runs here.`));
        }
      }
      if (!isPage || req.method === "HEAD") {
        res.writeHead(from.statusCode ?? 502, out as IncomingHttpHeaders);
        from.on("error", () => res.destroy());
        return void from.pipe(res);
      }
      const nonce = rules(out, `http://${req.headers.host}${SCRIPT_PATH}`);
      delete out["content-length"];
      const packed = { gzip: createGunzip, br: createBrotliDecompress, deflate: createInflate }[String(from.headers["content-encoding"] ?? "")];
      if (packed) delete out["content-encoding"];
      // Kept by the browser, it would be shown without its own server.
      out["cache-control"] = "no-store";
      res.writeHead(from.statusCode ?? 502, out as IncomingHttpHeaders);
      const bytes = packed ? from.pipe(packed()) : from;
      const fail = () => res.destroy();
      from.on("error", fail);
      bytes.on("error", fail);
      bytes.pipe(putIn(`<script src="${SCRIPT_PATH}"${nonce === null ? "" : ` nonce="${nonce}"`}></script>`)).pipe(res);
    });
    up.on("error", () => {
      if (res.headersSent) return void res.destroy();
      if (wantsPage) return notYet(req, res);
      res.writeHead(502).end();
    });
    req.pipe(up);
    res.on("close", () => up.destroy());
  }

  own = await listen(server, ports);
  return {
    port: own,
    to: (next) => (target = next),
    close: () => new Promise((done) => (server.closeAllConnections(), server.close(() => done()))),
  };
}

/** It starts, or starts again after a change of its settings: the page asks once more by itself. */
function notYet(_req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(503, { "content-type": "text/html; charset=utf-8", "content-security-policy": ONLY_US, "cache-control": "no-store" }).end(page("One moment", "The page is starting.", '<meta http-equiv="refresh" content="1">'));
}

/** Changes the page's own rules so far that our script may run and the app may show it. Gives back the nonce to use. */
function rules(headers: Record<string, string | string[] | undefined>, script: string): string | null {
  const given = headers["content-security-policy"];
  let nonce: string | null = null;
  const each = (given === undefined ? [] : Array.isArray(given) ? given : [given]).flatMap((v) => v.split(/,(?![^;]*')/)).map((policy) => {
    const parts = policy.split(";").map((p) => p.trim()).filter((p) => p !== "" && !/^(frame-ancestors|sandbox)\b/i.test(p));
    const at = ["script-src-elem", "script-src", "default-src"].map((name) => parts.findIndex((p) => p.toLowerCase().split(/\s/)[0] === name)).find((i) => i >= 0);
    if (at !== undefined) {
      nonce ??= /'nonce-([A-Za-z0-9+/=_-]+)'/.exec(parts[at]!)?.[1] ?? null;
      const [name, ...values] = parts[at]!.split(/\s+/);
      // It trusts only what it knows by name, so our script gets a name. Elsewhere one would switch off what the page allows.
      const named = values.some((v) => /^'(strict-dynamic|sha(256|384|512)-.*)'$/i.test(v)) && !values.some((v) => /^'nonce-/.test(v));
      if (named) nonce ??= randomBytes(16).toString("base64");
      const changed = [...values.filter((v) => v.toLowerCase() !== "'none'"), script, ...(named ? [`'nonce-${nonce}'`] : [])].join(" ");
      if (name!.toLowerCase() === "default-src") parts.push(`script-src ${changed}`);
      else parts[at] = `${name} ${changed}`;
    }
    return parts.join("; ");
  });
  headers["content-security-policy"] = [...each.filter(Boolean), ONLY_US];
  return nonce;
}

/** Behind `<head>`, before anything of the page runs. The rest goes through as it comes. */
function putIn(script: string): Transform {
  let start: Buffer | null = Buffer.alloc(0);
  const done = (t: Transform, end: boolean) => {
    if (start === null) return;
    // One byte is one letter here, so nothing of another encoding is broken.
    const text = start.toString("latin1");
    const head = /<head(\s[^>]*)?>/i.exec(text);
    if (!head && !end && start.length < MAX_HEAD && !/<body[\s>]/i.test(text)) return;
    const at = head ? head.index + head[0].length : (/^\s*(<!doctype[^>]*>)?\s*(<html(\s[^>]*)?>)?/i.exec(text)?.[0].length ?? 0);
    t.push(start.subarray(0, at));
    t.push(script);
    t.push(start.subarray(at));
    start = null;
  };
  return new Transform({
    transform(chunk: Buffer, _encoding, next) {
      if (start === null) return next(null, chunk);
      start = Buffer.concat([start, chunk]);
      done(this, false);
      next();
    },
    flush(next) {
      done(this, true);
      next();
    },
  });
}

/** Null = it leads away from the page's own server. */
function localPath(location: string, ports: readonly number[]): string | null {
  let url: URL;
  try {
    url = new URL(location, "http://relative.invalid");
  } catch {
    return "/";
  }
  if (url.hostname === "relative.invalid") return location;
  return ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(url.hostname) && ports.includes(Number(url.port || 80)) ? url.pathname + url.search + url.hash : null;
}

const TYPES: Record<string, string> = { ".html": "text/html", ".htm": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".txt": "text/plain", ".xml": "text/xml", ".pdf": "application/pdf", ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wasm": "application/wasm" };

/** A page that needs no program: its files as they are, and nothing outside of its folder. */
function sendFile(folder: string, req: IncomingMessage, res: ServerResponse): void {
  const gone = () => void res.writeHead(404, { "content-type": "text/html; charset=utf-8", "content-security-policy": ONLY_US }).end(page("There is no such page", "Look at the address, or go back to the first page."));
  let path: string;
  try {
    path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  } catch {
    return gone();
  }
  if (path.includes("\0") || path.split("/").some((p) => p.startsWith(".")) || isSecretPath(path)) return gone();
  try {
    const root = realpathSync(folder);
    let real = realpathSync(join(root, path));
    if (statSync(real).isDirectory()) real = realpathSync(join(real, "index.html"));
    if (!real.startsWith(root + sep) || isSecretPath(real.slice(root.length + 1)) || real.slice(root.length).includes(`${sep}.git${sep}`) || !statSync(real).isFile()) return gone();
    const type = TYPES[extname(real).toLowerCase()] ?? "application/octet-stream";
    const text = /^(text|application\/json)/.test(type);
    res.writeHead(200, { "content-type": text ? `${type}; charset=utf-8` : type, "cache-control": "no-store", "content-security-policy": ONLY_US });
    const file = createReadStream(real).on("error", () => res.destroy());
    if (type === "text/html") file.pipe(putIn(`<script src="${SCRIPT_PATH}"></script>`)).pipe(res);
    else file.pipe(res);
  } catch {
    gone();
  }
}

async function listen(server: Server, ports: readonly number[]): Promise<number> {
  for (const port of [...ports, 0]) {
    const ok = await new Promise<boolean>((done) => {
      const no = () => done(false);
      server.once("error", no).listen(port, "127.0.0.1", () => (server.off("error", no), done(true)));
    });
    if (ok) return (server.address() as { port: number }).port;
  }
  throw new Error("no port is free");
}
