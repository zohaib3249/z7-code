import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { stripVTControlCharacters } from "node:util";
import { spawnProgram } from "../lib/onWindows.ts";
import { killProcesses, killTrees, listProcesses, type ProcessRow, signalGroup, stillRunning } from "../lib/processTree.ts";

// Programs the app starts and keeps an eye on: what they write is kept, and they end with everything they started: at a
// stop, with the app, and after a crash of the app at its next start. What one is for (a page, a step, a script of a
// chat) is the business of who starts it, and so is whether it runs behind the lock (`locked` in lib/lock.ts).

const KEEP_LINES = 200;
const KEEP_TEXT = 200_000;
const END_MS = 1500;
/** How often it is looked what a program started since. */
const LOOK_MS = 10_000;

export interface ProgramStart {
  /** Whose it is, like a chat. For `of` and `stopAll`. */
  owner: string;
  name: string;
  /** The program and its words, as they are started: no shell. Behind the lock if it should be. */
  argv: readonly string[];
  cwd: string;
  env: Record<string, string>;
  /** Values that are never to be seen in what it writes. */
  hide?: readonly string[];
  /** It ended by itself: what it left running ends too, or stays until `stop`. */
  leftovers?: "end" | "keep";
  onOutput?: (text: string) => void;
  onEnd?: (code: number | null, signal: NodeJS.Signals | null) => void;
}
export interface Program {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly pid: number | undefined;
  /** `failed` = it ended with an error, or never ran. `stopped` = somebody ended it here. */
  readonly state: "running" | "ended" | "failed" | "stopped";
  readonly startedAt: string;
  readonly endedAt: string | null;
  /** Null while it runs, and when it never ran or was ended from outside. */
  readonly code: number | null;
  /** What it wrote last, line by line, also a line that is not finished. */
  readonly lines: string[];
  /** How many characters it has written so far. */
  readonly written: number;
  /** What came after this position. `at` = where to go on; `missed` = older text that is not kept any more was asked for. */
  since(position: number): { text: string; at: number; missed: boolean };
  /** Its code; null = it never ran. */
  readonly ended: Promise<number | null>;
}

interface Kept extends Program {
  pid: number | undefined;
  state: Program["state"];
  endedAt: string | null;
  code: number | null;
  written: number;
  child: ChildProcess | null;
  /** What it started, also what cut itself loose. Once it is gone, nothing else tells. */
  mine: ProcessRow[];
  done: string[];
  open: string;
  text: string;
}

/** Leaders of all that runs right now, so none outlives this app. */
const live = new Map<number, Kept>();
/** The processes of all of them, as last seen. */
export const programsNow = (): number[] => [...new Set([...live].flatMap(([pid, p]) => [pid, ...p.mine.map((r) => r.pid)]))];
process.on("exit", () => {
  if (live.size === 0) return;
  killProcesses(stillRunning(listProcesses(), [...live.values()].flatMap((p) => p.mine)));
  killTrees([...live.keys()]);
});

export class Programs {
  private readonly db: DatabaseSync;
  private readonly all = new Map<string, Kept>();
  private readonly timer: NodeJS.Timeout;
  /** Ended ones of which something may still run: the list of processes could not be read. */
  private unsure = 0;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.timer = setInterval(() => this.look(), LOOK_MS);
    this.timer.unref();
  }

  start(o: ProgramStart): Program {
    let over!: (code: number | null) => void;
    const [command = "", ...args] = o.argv;
    const hide = [...new Set(o.hide ?? [])].filter((v) => v !== "").sort((a, b) => b.length - a.length);
    const hidden = (text: string) => hide.reduce((t, v) => t.replaceAll(v, "•••"), text);
    const p: Kept = {
      id: randomUUID(),
      owner: o.owner,
      name: o.name,
      pid: undefined,
      state: "running",
      startedAt: new Date().toISOString(),
      endedAt: null,
      code: null,
      written: 0,
      child: null,
      mine: [],
      done: [],
      open: "",
      text: "",
      // An unfinished line can hold the first half of a hidden value.
      get lines() {
        return [...p.done, ...(p.open.trim() === "" || hide.length > 0 ? [] : [p.open])];
      },
      since: (position) => {
        const first = p.written - p.text.length;
        return { text: p.text.slice(Math.max(0, position - first)), at: p.written, missed: position < first };
      },
      ended: new Promise((r) => (over = r)),
    };
    const add = (text: string) => {
      p.text = (p.text + text).slice(-KEEP_TEXT);
      p.written += text.length;
      o.onOutput?.(text);
    };
    const take = (chunk: string) => {
      const clean = stripVTControlCharacters(chunk);
      const parts = (p.open + clean).split(/\r?\n|\r/);
      p.open = parts.pop()!.slice(-2000);
      const lines = parts.map((l) => hidden(l));
      p.done.push(...lines.map((l) => l.slice(0, 500)).filter((l) => l.trim() !== ""));
      if (p.done.length > KEEP_LINES) p.done.splice(0, p.done.length - KEEP_LINES);
      if (hide.length === 0) add(clean);
      else if (lines.length > 0) add(`${lines.join("\n")}\n`);
    };
    const finish = (state: Program["state"], code: number | null, signal: NodeJS.Signals | null = null) => {
      if (p.open.trim() !== "") {
        const last = hidden(p.open);
        if (hide.length > 0) add(last);
        p.done.push(last.slice(0, 500));
        p.open = "";
      }
      if (p.state === "running") p.state = state;
      [p.code, p.endedAt] = [code, new Date().toISOString()];
      o.onEnd?.(code, signal);
      over(state === "failed" && code === null && signal === null ? null : (code ?? 1));
    };
    this.all.set(p.id, p);
    // `pnpm dev` and the like: pnpm is a .cmd on Windows, found and run through cmd.exe there.
    const child = spawnProgram(command, args, { cwd: o.cwd, env: o.env, stdio: ["ignore", "pipe", "pipe"], detached: true, windowsHide: true });
    p.child = child;
    p.pid = child.pid;
    if (child.pid !== undefined) {
      live.set(child.pid, p);
      this.remember(p);
    }
    for (const from of [child.stdout!, child.stderr!]) from.setEncoding("utf8").on("data", take);
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (child.pid !== undefined) return;
      p.child = null;
      take(err.code === "ENOENT" ? `${command.split(/[\\/]/).at(-1)} is not on this computer.\n` : `${err.message}\n`);
      finish("failed", null);
    });
    child.on("exit", (code, signal) => {
      if (o.leftovers === "keep" && p.state === "running") {
        this.remember(p);
        p.child = null;
        p.mine = p.mine.filter((r) => r.pid !== child.pid);
        if (p.mine.length === 0) this.forget(child.pid!);
      } else {
        p.child = null;
        this.endAll(p, child.pid!);
      }
      // Its last words may still be on their way.
      setTimeout(() => finish(code === 0 ? "ended" : "failed", code, signal), 50);
    });
    return p;
  }

  /** Asked to end, then made to; whatever it started ends with it. */
  async stop(program: Program): Promise<void> {
    const p = this.all.get(program.id);
    if (!p) return;
    const { child } = p;
    if (child?.pid !== undefined && child.exitCode === null) {
      // Asked before: once it is gone, nothing tells what was its own.
      this.remember(p);
      if (p.state === "running") p.state = "stopped";
      const { mine } = p;
      const over = new Promise<void>((r) => child.once("exit", () => r()));
      signalGroup(child.pid, "SIGTERM");
      await Promise.race([over, new Promise((r) => setTimeout(r, END_MS))]);
      const all = listProcesses();
      if (all.length > 0) killProcesses(stillRunning(all, mine));
      else killTrees([child.pid]);
      await Promise.race([over, new Promise((r) => setTimeout(r, END_MS))]);
      this.forget(child.pid);
      await Promise.race([p.ended, new Promise((r) => setTimeout(r, END_MS))]);
    } else if (p.pid !== undefined && p.mine.length > 0) this.endAll(p, p.pid);
    this.all.delete(p.id);
  }

  of(owner: string): Program[] {
    return [...this.all.values()].filter((p) => p.owner === owner);
  }

  /** What runs of it now, also what it left running. */
  pidsOf(program: Program): number[] {
    const p = this.all.get(program.id);
    if (!p) return [];
    this.remember(p);
    return p.mine.map((r) => r.pid);
  }

  async stopAll(owner: string): Promise<void> {
    await Promise.all(this.of(owner).map((p) => this.stop(p)));
  }

  /** Call once at start-up: what still runs since the app was cut off ends. */
  recover(tries = 5): void {
    this.endLeft(this.db.prepare("SELECT pid, started FROM preview_processes").all() as { pid: number; started: string }[], tries);
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await Promise.all([...this.all.values()].map((p) => this.stop(p)));
  }

  /** Writes down what the programs started since. */
  look(): void {
    if (live.size === 0) return;
    const all = listProcesses();
    for (const p of this.all.values()) if (p.pid !== undefined && live.has(p.pid)) this.remember(p, all);
  }

  // ----------

  private under(all: readonly ProcessRow[], p: Kept): ProcessRow[] {
    const known = stillRunning(all, p.mine);
    // Once it and its whole group are gone, a stranger can have the number.
    if (p.child === null && !known.some((r) => r.group === p.pid)) return known;
    // Also what still carries the number of its group: a script's `nohup x &` that lost its parent.
    return stillRunning(all, [...known, ...all.filter((r) => r.pid === p.pid || r.group === p.pid)]);
  }

  private remember(p: Kept, all = listProcesses()): void {
    // A busy computer may not list them in time. What was known before still counts.
    if (all.length === 0) return;
    p.mine = this.under(all, p);
    const insert = this.db.prepare("INSERT OR REPLACE INTO preview_processes (pid, started) VALUES (?, ?)");
    for (const r of p.mine) insert.run(r.pid, r.started);
  }

  private endAll(p: Kept, pid: number): void {
    killTrees([pid]);
    this.endLeft(p.mine);
    p.mine = [];
    this.forget(pid);
  }

  /** A busy computer may not list its processes in time; then it is asked again, or they would run on for good. */
  private endLeft(rows: readonly { pid: number; started: string }[], tries = 5): void {
    const all = rows.length > 0 ? listProcesses() : [];
    if (rows.length > 0 && all.length === 0) {
      // They stay written down, so the next start of the app ends them.
      this.unsure += 1;
      if (tries > 1)
        setTimeout(() => {
          this.unsure -= 1;
          this.endLeft(rows, tries - 1);
        }, 2000).unref();
      return;
    }
    killProcesses(stillRunning(all, rows.map((r) => ({ ...r, parent: 0, group: 0 }))));
    try {
      const forget = this.db.prepare("DELETE FROM preview_processes WHERE pid = ? AND started = ?");
      for (const r of rows) forget.run(r.pid, r.started);
    } catch {
      // the app is closing
    }
  }

  private forget(pid: number): void {
    live.delete(pid);
    if (live.size > 0 || this.unsure > 0) return;
    try {
      this.db.exec("DELETE FROM preview_processes");
    } catch {
      // the app is closing
    }
  }
}
