import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { locked } from "../../lib/lock.ts";
import { spawnProgram } from "../../lib/onWindows.ts";
import { signalGroup } from "../../lib/processTree.ts";
import { system } from "../../system/index.ts";

/** How to reach a tool server, secrets filled in. */
export type Connection = { type: "stdio"; command: string; args: string[]; env: Record<string, string> } | { type: "http"; url: string; headers: Record<string, string> };

/** `message` is for the user. */
export class ToolServerError extends Error {}

const HELLO = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "z7-code", version: "1" } };
type Tool = { name: string; about: string };
type Reply = { id?: number; result?: Record<string, unknown>; error?: { message?: string } };

/** Starts or calls the server, says hello (Model Context Protocol) and asks which tools it has. Leaves nothing running. */
export async function listTools(to: Connection, timeoutMs = 30_000): Promise<Tool[]> {
  const line = to.type === "stdio" ? overProgram(to, timeoutMs) : overWeb(to, timeoutMs);
  try {
    await line.ask("initialize", HELLO);
    await line.tell("notifications/initialized");
    const tools: Tool[] = [];
    let cursor: unknown;
    for (let page = 0; page < 20; page += 1) {
      const { tools: some, nextCursor } = await line.ask("tools/list", cursor === undefined ? {} : { cursor });
      if (!Array.isArray(some)) throw new ToolServerError("It answers, but not the way a tool server does. Check the command or address in its instructions.");
      for (const t of some as Record<string, unknown>[]) tools.push({ name: String(t.name), about: String(t.description ?? "").split("\n")[0]!.slice(0, 200) });
      if (typeof nextCursor !== "string") break;
      cursor = nextCursor;
    }
    return tools;
  } finally {
    line.close();
  }
}

interface Line {
  ask(method: string, params: unknown): Promise<Record<string, unknown>>;
  tell(method: string): Promise<void>;
  close(): void;
}

const answerOf = (reply: Reply): Record<string, unknown> => {
  if (reply.error) throw new ToolServerError(`It refused: ${String(reply.error.message ?? "no reason given").slice(0, 200)}`);
  return reply.result ?? {};
};

function overProgram({ command, args, env }: Extract<Connection, { type: "stdio" }>, timeoutMs: number): Line {
  // In a group of its own, so what it starts ends with it.
  // Closed off as in a chat, so what works here works there.
  const all = { ...process.env, ...env };
  const [program, words] = locked(command, args, { env: all, cwd: homedir() });
  // `npx` and `uvx` are a .cmd or an .exe on Windows: found there, and a .cmd run through cmd.exe.
  const child = spawnProgram(program, words, { cwd: homedir(), env: all, stdio: ["pipe", "pipe", "pipe"], detached: true, windowsHide: true });
  const waiting = new Map<number, { done: (r: Reply) => void; failed: (e: Error) => void }>();
  let said = "";
  let ended: Error | null = null;
  const end = (err: Error) => {
    ended ??= err;
    for (const w of waiting.values()) w.failed(ended);
    waiting.clear();
  };
  child.on("error", (e: NodeJS.ErrnoException) => end(new ToolServerError(e.code === "ENOENT" ? `The program "${command}" is not on this computer. Install it, or write its full path.` : `The program "${command}" can't be started. Check that you are allowed to run it.`)));
  child.stderr.on("data", (d: Buffer) => (said = (said + d.toString("utf8")).slice(-2_000)));
  child.on("exit", () => {
    // Its last words may hold a secret we gave it.
    const secrets = Object.values(env).filter((v) => v.length > 3);
    const last = secrets.reduce((t, v) => t.replaceAll(v, "…"), said).trim().split("\n").at(-1)?.slice(0, 200);
    setTimeout(() => end(new ToolServerError(`The program stopped before it answered.${last ? ` Its last line: ${last}` : " Try the command in a terminal to see why."}`)), 50);
  });
  child.stdin.on("error", () => {});
  createInterface({ input: child.stdout }).on("line", (l) => {
    try {
      const reply = JSON.parse(l) as Reply;
      if (typeof reply.id !== "number") return;
      waiting.get(reply.id)?.done(reply);
      waiting.delete(reply.id);
    } catch {
      // not for us: some programs also print other things
    }
  });
  const timer = setTimeout(() => end(new ToolServerError("The program started but did not answer in time. Try the command in a terminal; the first start can take a while when it downloads something.")), timeoutMs);
  let id = 0;
  return {
    ask: (method, params) =>
      new Promise((resolve, reject) => {
        if (ended) return reject(ended);
        id += 1;
        waiting.set(id, {
          done: (r) => {
            try {
              resolve(answerOf(r));
            } catch (err) {
              reject(err as Error);
            }
          },
          failed: reject,
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      }),
    tell: async (method) => void child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`),
    close: () => {
      clearTimeout(timer);
      if (child.pid === undefined) return;
      const pid = child.pid;
      signalGroup(pid, "SIGTERM");
      // Windows ends it for good at once; a second time could meet another program with the same pid.
      if (system.places.hasProcessGroups) setTimeout(() => signalGroup(pid, "SIGKILL"), 1_000).unref();
    },
  };
}

function overWeb({ url, headers }: Extract<Connection, { type: "http" }>, timeoutMs: number): Line {
  const stop = AbortSignal.timeout(timeoutMs);
  let session: string | null = null;
  let id = 0;
  const send = async (body: unknown) => {
    let res: Response;
    try {
      res = await fetch(url, { method: "POST", redirect: "manual", signal: stop, headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream", ...(session ? { "mcp-session-id": session, "mcp-protocol-version": HELLO.protocolVersion } : {}) }, body: JSON.stringify(body) });
    } catch {
      throw new ToolServerError(stop.aborted ? "The address did not answer in time. Try again later." : "The address can't be reached. Check it and your internet connection.");
    }
    session = res.headers.get("mcp-session-id") ?? session;
    if (res.status === 401 || res.status === 403) throw new ToolServerError("It wants you to sign in. Add the header it asks for (often Authorization) with your key.");
    if (res.status === 404 || res.status === 405) throw new ToolServerError("There is no tool server at this address. Check it in the instructions of the tool; it often ends with /mcp.");
    if (!res.ok) throw new ToolServerError(`The address answers with an error (${res.status}). Try again later, or check the address.`);
    return res;
  };
  return {
    ask: async (method, params) => {
      id += 1;
      const res = await send({ jsonrpc: "2.0", id, method, params });
      return answerOf(res.headers.get("content-type")?.includes("text/event-stream") ? await fromEvents(res, id) : ((await res.json().catch(() => ({ error: { message: "the answer is not one of a tool server" } }))) as Reply));
    },
    tell: async (method) => void (await (await send({ jsonrpc: "2.0", method })).body?.cancel()),
    close: () => {
      if (session) void fetch(url, { method: "DELETE", signal: AbortSignal.timeout(5_000), headers: { ...headers, "mcp-session-id": session } }).catch(() => {});
    },
  };
}

/** The answer with this number out of a stream of events. */
async function fromEvents(res: Response, id: number): Promise<Reply> {
  let text = "";
  const decoder = new TextDecoder();
  try {
    for await (const chunk of res.body!) {
      text += decoder.decode(chunk as Uint8Array, { stream: true });
      const events = text.split(/\r?\n\r?\n/);
      text = events.pop()!;
      for (const e of events) {
        const data = e.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
        if (data === "") continue;
        const reply = JSON.parse(data) as Reply;
        if (reply.id === id) return reply;
      }
    }
  } catch {
    // broken off or not JSON
  }
  throw new ToolServerError("The address stopped in the middle of its answer. Try again.");
}
