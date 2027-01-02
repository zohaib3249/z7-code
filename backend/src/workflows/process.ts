import { type ChildProcess, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Fence, locked } from "../lib/lock.ts";
import { windowsBasics } from "../lib/onWindows.ts";
import { killProcesses, killTrees, listProcesses, withDescendants } from "../lib/processTree.ts";

export interface Start {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  onLine(text: string): void;
}

const MAX_OPEN_LINE = 200_000;
/**
 * Starts all steps of a job from behind one lock: macOS only lets a step stop what an earlier one started when both are
 * behind the same one. After a step ended it may write a little longer; one it left running keeps the pipe open.
 */
const INSIDE = `import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
process.on("message", ({ id, command, args, cwd, env }) => {
  const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let over = false;
  const done = (code) => over || ((over = true), process.send({ id, code }));
  if (child.pid) process.send({ id, pid: child.pid });
  [child.stdout, child.stderr].forEach((stream, from) => {
    const decoder = new StringDecoder("utf8");
    stream?.on("data", (chunk) => over || process.send({ id, from, text: decoder.write(chunk) }));
  });
  child.on("error", (err) => {
    process.send({ id, from: 1, text: err.code === "ENOENT" ? "“" + command + "” or the folder it should run in is not there.\\n" : "“" + command + "” could not be started: " + err.message + "\\n" });
    done(127);
  });
  child.on("close", (code) => done(code ?? 1));
  child.on("exit", (code) => setTimeout(() => done(code ?? 1), 400));
});
process.on("disconnect", () => process.exit());
`;

const all = new Set<Processes>();
process.on("exit", () => {
  for (const p of all) p.end();
});

interface Going {
  pid?: number;
  open: [string, string];
  onLine(text: string): void;
  done(code: number): void;
}
/** From behind the lock: nothing in it is taken for more than text and numbers. */
type Said = { id?: unknown; pid?: unknown; from?: unknown; text?: unknown; code?: unknown };

/** What a job started. A server it left running for its next steps ends with the job. */
export class Processes {
  private readonly fence: Fence;
  private readonly root: string;
  private inside: ChildProcess | undefined;
  private readonly going = new Map<number, Going>();
  private count = 0;

  constructor(root: string, fence: Fence) {
    this.root = root;
    this.fence = fence;
  }

  end(): void {
    all.delete(this);
    const pid = this.inside?.pid;
    this.inside = undefined;
    if (pid !== undefined) killTrees([pid]);
  }

  private start(): ChildProcess {
    const file = join(this.root, "_steps.mjs");
    writeFileSync(file, INSIDE);
    // Windows: Node needs its basics there (SystemRoot) for its network and its random numbers.
    const env = { ...windowsBasics(), PATH: process.platform === "win32" ? "" : "/usr/bin:/bin", TMPDIR: this.root, ...(process.platform === "win32" ? { TEMP: this.root, TMP: this.root } : {}) };
    const child = spawn(...locked(process.execPath, [file], { env, cwd: this.root, fence: this.fence }), { cwd: this.root, env, stdio: ["ignore", "ignore", "pipe", "ipc"], detached: true, serialization: "json", windowsHide: true });
    let problem = "";
    child.stderr!.on("data", (chunk: Buffer) => (problem = (problem + chunk.toString()).slice(-2000)));
    child.on("message", (said) => this.heard(said as Said));
    child.on("error", (err) => console.error("the steps of a workflow could not be started", err));
    child.on("close", () => {
      if (this.inside === child) this.inside = undefined;
      if (this.going.size > 0 && problem !== "") console.error("the steps of a workflow broke off", problem);
      for (const g of [...this.going.values()]) g.done(1);
    });
    all.add(this);
    return child;
  }

  private heard({ id, pid, from, text, code }: Said): void {
    const g = this.going.get(id as number);
    if (!g) return;
    if (typeof pid === "number") g.pid = pid;
    if (typeof text === "string") {
      const side = from === 1 ? 1 : 0;
      const lines = (g.open[side] + text).split("\n");
      g.open[side] = lines.pop()!;
      for (const line of lines) g.onLine(line);
      if (g.open[side].length > MAX_OPEN_LINE) g.onLine(g.open[side]), (g.open[side] = "");
    }
    if (typeof code === "number") g.done(code);
  }

  /** Its exit code; null = it was stopped. Never throws: what went wrong is a line. */
  run({ command, args, cwd, env, signal, onLine }: Start): Promise<number | null> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve(null);
      const id = ++this.count;
      const child = (this.inside ??= this.start());
      const kill = () => {
        const top = child.pid;
        const now = listProcesses();
        // Only what really is under it: the number was said from behind the lock.
        const mine = top === undefined ? [] : withDescendants(now, [top]).filter((p) => p.pid !== top);
        killProcesses(withDescendants(mine, g.pid === undefined ? [] : [g.pid]).map((p) => ({ ...p, group: -1 })));
        g.done(1);
      };
      const g: Going = {
        open: ["", ""],
        onLine,
        done: (code) => {
          for (const open of g.open) if (open !== "") onLine(open);
          this.going.delete(id);
          signal.removeEventListener("abort", kill);
          resolve(signal.aborted ? null : code);
        },
      };
      this.going.set(id, g);
      signal.addEventListener("abort", kill, { once: true });
      child.send({ id, command, args, cwd, env }, (err) => err && this.going.has(id) && g.done(1));
    });
  }
}
