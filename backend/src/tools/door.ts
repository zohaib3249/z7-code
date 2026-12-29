import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { isHostAllowed } from "../ws/origin.ts";
import { answersOf, type Answers, type Message, type OwnTool } from "./ownServer.ts";

// The app's own tools for agent programs that are not Claude: Model Context Protocol over HTTP, on this computer only.
// A server of its own that knows nothing but these tools, so it is no way to the app: see "The door" in docs/design.md.

const MOST_BYTES = 16 * 1024 * 1024;
/** So nobody on the way takes a question to the user for a dead line. */
const ALIVE_MS = 10_000;
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export interface Way {
  /** Whoever knows this can call the tools it was made for, until `close`. */
  url: string;
  /** Resolves with true once the program has asked which tools there are (`connected`: it said hello and goes on), with false when it didn't in time. */
  took(what: "listed" | "connected", withinMs: number): Promise<boolean>;
  close(): void;
}
interface Behind {
  answers: Answers;
  open: Set<ServerResponse>;
  /** Calls that are going on: the program's number for each, and ours. */
  calls: Map<unknown, string>;
  did: Record<"listed" | "connected", () => void>;
}

export class Door {
  private readonly ways = new Map<string, Behind>();
  private server: Promise<Server> | null = null;
  private readonly aliveMs: number;

  constructor({ aliveMs = ALIVE_MS }: { aliveMs?: number } = {}) {
    this.aliveMs = aliveMs;
  }

  async open(name: string, tools: readonly OwnTool[]): Promise<Way> {
    const server = await (this.server ??= this.listen());
    const token = randomBytes(32).toString("hex");
    const listed = signal();
    const connected = signal();
    const behind: Behind = { answers: answersOf(name, tools), open: new Set(), calls: new Map(), did: { listed: listed.give, connected: connected.give } };
    this.ways.set(token, behind);
    return {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${token}`,
      took: (what, withinMs) => {
        let timer: NodeJS.Timeout | undefined;
        return Promise.race([{ listed, connected }[what].given, new Promise<boolean>((done) => (timer = setTimeout(() => done(false), withinMs)))]).finally(() => clearTimeout(timer));
      },
      close: () => {
        this.ways.delete(token);
        for (const res of behind.open) res.destroy();
      },
    };
  }

  private async listen(): Promise<Server> {
    const server = createServer((req, res) => {
      this.asked(req, res).catch((err: unknown) => {
        console.error("a call of the app's tools could not be answered", err);
        if (res.headersSent) res.destroy();
        else said(res, 500);
      });
    });
    try {
      await new Promise<void>((ok, no) => server.once("error", no).listen(0, "127.0.0.1", ok));
    } catch (err) {
      this.server = null;
      throw err;
    }
    // It is never what keeps the app running.
    server.unref();
    return server;
  }

  private async asked(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Programs send no origin. A page in the browser does, whichever it is.
    if (!isHostAllowed(req.headers.host) || req.headers.origin !== undefined) return said(res, 403);
    const token = (req.url ?? "").slice(1);
    const behind = this.ways.get(token);
    if (!behind) return said(res, 404);
    if (req.method !== "POST") return said(res, 405);
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return said(res, 415);
    const message = await read(req);
    if (message === "too long") return said(res, 413);
    if (message === null) return said(res, 400);
    // It may have ended while this came in.
    if (this.ways.get(token) !== behind) return said(res, 404);
    const { id, method, params = {} } = message;
    if (id === undefined || method === undefined) {
      if (method === "notifications/cancelled") behind.answers.cancel(behind.calls.get(params.requestId));
      if (method === "notifications/initialized") behind.did.connected();
      return said(res, 202);
    }
    if (method === "tools/call") return this.call(message, req, res, behind);
    const result = await behind.answers.answer(method === "initialize" && !VERSIONS.includes(String(params.protocolVersion)) ? { ...message, params: { ...params, protocolVersion: VERSIONS[0] } } : message);
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(replyTo(id, result)));
    if (method === "tools/list") behind.did.listed();
  }

  /** The user may take their time, so it says now and then that it is still there. */
  private async call(message: Message, req: IncomingMessage, res: ServerResponse, behind: Behind): Promise<void> {
    const streams = /text\/event-stream/i.test(req.headers.accept ?? "");
    const progress = (message.params?._meta as { progressToken?: string | number } | undefined)?.progressToken;
    const event = (data: unknown) => res.write(`event: message\ndata: ${JSON.stringify(data)}\n\n`);
    behind.open.add(res);
    // A number of its own: two lines of one program may count alike.
    const own = randomBytes(8).toString("hex");
    behind.calls.set(message.id, own);
    let over = false;
    res.once("close", () => {
      behind.open.delete(res);
      if (behind.calls.get(message.id) === own) behind.calls.delete(message.id);
      if (!over) behind.answers.cancel(own);
    });
    let n = 0;
    if (streams) res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" }).flushHeaders();
    const alive = setInterval(() => {
      if (!streams) return;
      if (progress === undefined) res.write(": still here\n\n");
      else event({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: progress, progress: ++n } });
    }, this.aliveMs);
    try {
      const result = replyTo(message.id!, await behind.answers.answer({ ...message, id: own }));
      over = true;
      if (res.destroyed) return;
      if (!streams) return void res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(result));
      event(result);
      res.end();
    } finally {
      clearInterval(alive);
    }
  }
}

const signal = () => {
  let give = () => {};
  const given = new Promise<boolean>((done) => (give = () => done(true)));
  return { given, give };
};
const replyTo = (id: number | string, result: unknown) => (result === undefined ? { jsonrpc: "2.0", id, error: { code: -32601, message: "not known" } } : { jsonrpc: "2.0", id, result });
const said = (res: ServerResponse, status: number): void => void res.writeHead(status, { "cache-control": "no-store" }).end();

async function read(req: IncomingMessage): Promise<Message | null | "too long"> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MOST_BYTES) return "too long";
    parts.push(part);
  }
  try {
    const message = JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
    return typeof message === "object" && message !== null && !Array.isArray(message) ? (message as Message) : null;
  } catch {
    return null;
  }
}
