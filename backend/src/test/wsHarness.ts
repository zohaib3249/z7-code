import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClientMsg, ServerMsg } from "../../../shared/protocol.ts";
import { PROTOCOL_VERSION } from "../../../shared/protocol.ts";
import { startServer, type RunningServer, type ServerDeps, type ServerOptions } from "../server.ts";
import { createTeam } from "../team.ts";
import { createWork } from "../workspace/work.ts";
import { RunManager } from "../runs/RunManager.ts";
import { FakeProvider } from "./fakeProvider.ts";
import { newStore, seedThread } from "./fixtures.ts";

/** Real server on a random port with an in-memory DB and a hand-driven Claude. */
export async function startTestServer(opts: Partial<ServerOptions> = {}, more: Partial<ServerDeps> = {}) {
  const deps = newStore();
  const provider = new FakeProvider();
  const team = createTeam({ db: deps.db, store: deps.store, dataDir: join(tmpdir(), "z7-no-data") });
  // Not started: no test asks the real GitHub.
  const work = createWork({ db: deps.db, store: deps.store, team, dataDir: join(tmpdir(), "z7-no-data"), ghPath: "/nope/gh", trashPath: join(import.meta.dirname, "fakeTrash.mjs") });
  const runs = new RunManager({ db: deps.db, store: deps.store, stream: deps.stream, provider, asks: work.asks, snapshots: work.snapshots, plans: work.plans });
  work.connect(runs);
  const start = (port: number): Promise<RunningServer> => startServer({ db: deps.db, bus: deps.bus, store: deps.store, stream: deps.stream, runs, team, work, ...more }, { ...opts, port });
  const server = await start(opts.port ?? 0);
  return { ...deps, provider, runs, team, work, server, start, url: (q = `v=${PROTOCOL_VERSION}`) => `ws://127.0.0.1:${server.port}/ws?${q}` };
}

/** The same with one chat that has a folder. `close` also stops the runs. */
export async function startRunServer() {
  const s = await startTestServer();
  const dir = mkdtempSync(join(tmpdir(), "z7-ws-"));
  const close = async () => {
    await s.server.close();
    await s.runs.shutdown();
    rmSync(dir, { recursive: true, force: true });
  };
  return { ...s, threadId: seedThread(s.store, { worktreePath: dir }).id, close };
}

/** A global-WebSocket client that records every frame and can wait for one. */
export class TestClient {
  readonly ws: WebSocket;
  readonly frames: ServerMsg[] = [];
  closed: { code: number; reason: string } | null = null;
  private waiters: Array<() => void> = [];

  constructor(url: string, headers?: Record<string, string>) {
    this.ws = new (WebSocket as unknown as new (u: string, o?: unknown) => WebSocket)(url, headers ? { headers } : undefined);
    this.ws.onmessage = (e) => {
      this.frames.push(JSON.parse(String(e.data)) as ServerMsg);
      this.wake();
    };
    this.ws.onclose = (e) => {
      this.closed = { code: e.code, reason: e.reason };
      this.wake();
    };
    this.ws.onerror = () => {};
  }

  static async open(url: string, headers?: Record<string, string>): Promise<TestClient> {
    const c = new TestClient(url, headers);
    await c.waitFor((m) => m.t === "hello");
    return c;
  }

  send(msg: ClientMsg | string): void {
    this.ws.send(typeof msg === "string" ? msg : JSON.stringify(msg));
  }

  private wake() {
    for (const w of this.waiters.splice(0)) w();
  }

  /** Resolve with the first frame (from `from` on) that matches. */
  async waitFor<T extends ServerMsg>(pred: (m: ServerMsg) => m is T, timeoutMs?: number, from?: number): Promise<T>;
  async waitFor(pred: (m: ServerMsg) => boolean, timeoutMs?: number, from?: number): Promise<ServerMsg>;
  async waitFor(pred: (m: ServerMsg) => boolean, timeoutMs = 2000, from = 0): Promise<ServerMsg> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const hit = this.frames.slice(from).find(pred);
      if (hit) return hit;
      if (this.closed) throw new Error(`socket closed (${this.closed.code}) before a matching frame`);
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`no matching frame in ${timeoutMs} ms; got ${JSON.stringify(this.frames)}`);
      await new Promise<void>((r) => {
        const t = setTimeout(r, left);
        this.waiters.push(() => {
          clearTimeout(t);
          r();
        });
      });
    }
  }

  async waitClosed(timeoutMs = 2000): Promise<{ code: number; reason: string }> {
    const deadline = Date.now() + timeoutMs;
    while (!this.closed) {
      if (Date.now() > deadline) throw new Error("socket did not close");
      await new Promise((r) => setTimeout(r, 10));
    }
    return this.closed;
  }

  close() {
    this.ws.close();
  }
}

/** Raw upgrade attempt; returns the HTTP status the server answered with (101 on success). */
export function upgradeStatus(port: number, headers: Record<string, string>, path = `/ws?v=${PROTOCOL_VERSION}`): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1",
      port,
      path,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
        ...headers,
      },
    });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}
