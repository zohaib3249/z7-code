import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { markDevice } from "./fromDevice.ts";
import { PAIR_PAGE, PAIR_RULES } from "./pairPage.ts";
import { hashOf, type Pairing } from "./pairing.ts";

// Where devices come in: apart from the page's own port, on 127.0.0.1, and only through our helper (remote/main.go).
// Whoever is not paired gets the page to enter a code, and the same empty no for everything else.

const HELPER_HEADER = "x-z7-helper";
const DEVICE_HEADER = "x-z7-device";
/** `__Host-`: only over HTTPS and only for this very name, so nobody else in the network can set or get it. */
const COOKIE = "__Host-z7";
const TICKET = "__Host-z7-ask";
/** As long as browsers keep one; renewed each time the page is opened. */
const COOKIE_DAYS = 400;
const MAX_STRANGER_BODY = 2_048;
const STRANGER_MS = 10_000;
const REFUSED_AFTER_MS = 1_000;
const MOST_WAITING = 50;
const MOST_SOCKETS = 40;
/** They say nothing, and phones get them without cookies for the home screen. */
const OPEN_FILES = new Set(["/manifest.json", "/icon-180.png", "/icon-512.png"]);

export interface DoorDeps {
  /** Made anew at each start; the helper shows it with every request. */
  secret: string;
  /** The one name devices call this computer by. Null = not known yet, so nobody gets in. */
  host: () => string | null;
  pairing: Pairing;
  /** The id of the device this secret belongs to. */
  known: (secret: string) => string | null;
  /** A new device; returns its secret. */
  add: (name: string) => string;
  /** The app itself (server.ts). */
  app: { request(req: IncomingMessage, res: ServerResponse): void; upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void };
  /** A device came or went. */
  changed: () => void;
}

export class Door {
  private readonly deps: DoorDeps;
  private readonly secret: Buffer;
  private readonly server: Server;
  private readonly sockets = new Map<string, Set<Duplex>>();
  private readonly all = new Set<Socket>();
  /** Refusals that are held back a little; the oldest goes when there are too many. */
  private waiting: ServerResponse[] = [];

  constructor(deps: DoorDeps) {
    this.deps = deps;
    this.secret = hashOf(deps.secret);
    this.server = createServer({ maxHeaderSize: 16 * 1024, headersTimeout: STRANGER_MS, requestTimeout: 120_000, connectionsCheckingInterval: 5_000 }, (req, res) => {
      this.request(req, res).catch((err: unknown) => {
        console.error("a request of a device failed", err);
        res.destroy();
      });
    });
    this.server.maxConnections = 500;
    this.server.on("connection", (s) => {
      this.all.add(s);
      s.once("close", () => this.all.delete(s));
    });
    this.server.on("upgrade", (req, socket, head) => this.upgrade(req, socket, head));
  }

  listen(port: number): Promise<number> {
    return new Promise((done, no) => {
      this.server.once("error", no);
      this.server.listen(port, "127.0.0.1", () => {
        this.server.off("error", no);
        done((this.server.address() as { port: number }).port);
      });
    });
  }

  close(): Promise<void> {
    return new Promise((done) => {
      this.server.close(() => done());
      for (const s of this.all) s.destroy();
    });
  }

  isHere(id: string): boolean {
    return (this.sockets.get(id)?.size ?? 0) > 0;
  }

  /** After it was removed: what is open ends now. */
  end(id: string): void {
    for (const s of this.sockets.get(id) ?? []) s.destroy();
  }

  private async request(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.isHelper(req) || !this.isAddressed(req)) return refuse(res, 404);
    const path = (req.url ?? "/").split("?")[0]!;
    if (path.startsWith("/pair/")) return this.pair(path, req, res);
    const reads = req.method === "GET" || req.method === "HEAD";
    if (reads && OPEN_FILES.has(path)) return this.deps.app.request(only(req), res);
    const opens = reads && req.headers["sec-fetch-mode"] !== "cors" && !path.startsWith("/api") && !path.startsWith("/ws");
    const id = this.who(req);
    if (id === null) return opens && !path.startsWith("/assets/") ? pairPage(res) : refuse(res, 401);
    // Another website, or another machine in the same network, which browsers take for the same site.
    const from = req.headers["sec-fetch-site"];
    if (reads ? !opens && from !== undefined && from !== "same-origin" && from !== "none" : !this.isOwnPage(req)) return refuse(res, 403);
    res.setHeader("x-frame-options", "DENY");
    res.setHeader("strict-transport-security", "max-age=31536000");
    res.setHeader("referrer-policy", "no-referrer");
    if (opens && !path.startsWith("/assets/")) res.setHeader("set-cookie", cookie(COOKIE, read(req, COOKIE)!, COOKIE_DAYS * 86_400));
    markDevice(req, id);
    this.deps.app.request(only(req), res);
  }

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const no = (status: string) => void socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.on("error", () => socket.destroy());
    if (!this.isHelper(req) || !this.isAddressed(req)) return no("404 Not Found");
    const id = this.who(req);
    if (id === null) return no("401 Unauthorized");
    if (!this.isOwnPage(req)) return no("403 Forbidden");
    const open = this.sockets.get(id) ?? new Set<Duplex>();
    if (open.size >= MOST_SOCKETS) return no("429 Too Many Requests");
    this.sockets.set(id, open.add(socket));
    socket.once("close", () => {
      open.delete(socket);
      if (open.size === 0) this.deps.changed();
    });
    if (open.size === 1) this.deps.changed();
    markDevice(req, id);
    this.deps.app.upgrade(only(req), socket, head);
  }

  private async pair(path: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST" || !this.isOwnPage(req)) return refuse(res, 404);
    switch (path) {
      case "/pair/known":
        return refuse(res, this.who(req) === null ? 401 : 204);
      case "/pair/ask": {
        const { end, code } = (await body(req, res)) ?? {};
        if (res.destroyed) return;
        const ticket = typeof end === "string" && typeof code === "string" ? this.deps.pairing.try(end, code, nameOf(req)) : null;
        if (ticket === null) return this.refuseLater(res);
        res.setHeader("set-cookie", cookie(TICKET, ticket, 300));
        return answer(res, { state: "asked" });
      }
      case "/pair/wait": {
        const got = this.deps.pairing.take(read(req, TICKET) ?? "");
        if (got.state === "yes") res.setHeader("set-cookie", [cookie(COOKIE, this.deps.add(got.name), COOKIE_DAYS * 86_400), cookie(TICKET, "", 0)]);
        return answer(res, { state: got.state });
      }
      default:
        return refuse(res, 404);
    }
  }

  /** Slows down guessing. Whoever has the right words never waits here. */
  private refuseLater(res: ServerResponse): void {
    this.waiting.push(res);
    if (this.waiting.length > MOST_WAITING) this.waiting.shift()!.destroy();
    setTimeout(() => {
      this.waiting = this.waiting.filter((r) => r !== res);
      if (!res.destroyed) answer(res, { state: "refused" });
    }, REFUSED_AFTER_MS).unref();
  }

  private isHelper(req: IncomingMessage): boolean {
    const shown = req.headers[HELPER_HEADER];
    return timingSafeEqual(hashOf(typeof shown === "string" ? shown : ""), this.secret);
  }

  private isAddressed(req: IncomingMessage): boolean {
    const host = this.deps.host();
    return host !== null && req.headers.host?.toLowerCase() === host;
  }

  private isOwnPage(req: IncomingMessage): boolean {
    return req.headers.origin === `https://${this.deps.host()}`;
  }

  private who(req: IncomingMessage): string | null {
    const secret = read(req, COOKIE);
    return secret === undefined ? null : this.deps.known(secret);
  }
}

/** Neither the secret of the device nor that of the helper goes any further. */
function only(req: IncomingMessage): IncomingMessage {
  const gone = new Set(["cookie", HELPER_HEADER, DEVICE_HEADER]);
  for (const name of gone) delete req.headers[name];
  const raw = req.rawHeaders;
  for (let i = raw.length - 2; i >= 0; i -= 2) if (gone.has(raw[i]!.toLowerCase())) raw.splice(i, 2);
  return req;
}

const cookie = (name: string, value: string, seconds: number) => `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Strict`;
const read = (req: IncomingMessage, name: string): string | undefined =>
  req.headers.cookie?.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);

function refuse(res: ServerResponse, status: number): void {
  res.writeHead(status, { "cache-control": "no-store", ...(status === 204 ? {} : { "content-length": 0 }) }).end();
}
function answer(res: ServerResponse, what: object): void {
  res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" }).end(JSON.stringify(what));
}
function pairPage(res: ServerResponse): void {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": PAIR_RULES, "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" }).end(PAIR_PAGE);
}

/** Null = too long, too slow or not readable. */
async function body(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | null> {
  const late = setTimeout(() => res.destroy(), STRANGER_MS);
  try {
    let text = "";
    for await (const part of req) {
      text += String(part);
      if (text.length > MAX_STRANGER_BODY) {
        res.destroy();
        return null;
      }
    }
    const read = JSON.parse(text) as unknown;
    return typeof read === "object" && read !== null ? (read as Record<string, unknown>) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(late);
  }
}

/** "annas-iphone, Safari": its name in the private network, which it can't make up, and what it says it is. */
export function nameOf(req: IncomingMessage): string {
  const agent = req.headers["user-agent"] ?? "";
  const browser = [["Z7CodeApp", "Z7 Code app"], ["Edg", "Edge"], ["Firefox", "Firefox"], ["FxiOS", "Firefox"], ["CriOS", "Chrome"], ["Chrome", "Chrome"], ["Safari", "Safari"]].find(([mark]) => agent.includes(mark!))?.[1];
  const kind = ["iPhone", "iPad", "Android", "Macintosh", "Windows", "Linux"].find((k) => agent.includes(k));
  let said = "";
  try {
    said = decodeURIComponent(String(req.headers[DEVICE_HEADER] ?? "").replaceAll("+", " "));
  } catch {
    // no name then
  }
  return cleanName([said || (kind === "Macintosh" ? "Mac" : kind) || "A device", browser].filter(Boolean).join(", "));
}

/** No letters that hide or turn around what stands beside them. */
export const cleanName = (name: string): string => name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").replace(/\s+/g, " ").trim().slice(0, 60);
