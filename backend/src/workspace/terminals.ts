import { withInstalled } from "../providers/install.ts";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import type { IPty } from "node-pty";
import type { TerminalInfo } from "../../../shared/work.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { exec } from "../lib/exec.ts";
import { isWindows, windowsShell, withPath } from "../lib/onWindows.ts";
import { killTrees } from "../lib/processTree.ts";
import { realPath } from "../lib/realPath.ts";
import type { ChatFiles } from "./files.ts";
import { inShell } from "./plays.ts";

const MAX_PER_CHAT = 12;
/** So much of what was written is there again after a reload. */
const KEEP = 400_000;
/** More than this waiting for a page: the program is held until it has caught up. */
const MAX_WAITING = 2 * 1024 * 1024;
const BATCH_MS = 8;
const QUIET_MS = 700;
/** A program that is told to end gets this long. */
const END_MS = 1500;
/** A shell that says nothing at its start gets its first line after this. */
const FIRST_MS = 5000;

/** The other end: a page that shows the terminal. */
export interface Screen {
  readonly waiting: number;
  out(data: string): void;
  /** Somebody else, or this page, gave it another size. */
  size(cols: number, rows: number): void;
  ended(code: number | null): void;
}

/** A command that stands in a terminal from the start. */
export interface ByHand {
  cwd: string;
  env: Record<string, string>;
  /** One line. */
  text: string;
  run: boolean;
  /** Runs of files and tests: all take the same terminal, one after the other. */
  shared?: boolean;
}
const aboutOf = (by: ByHand) => (by.shared ? "runs" : `${by.cwd}\n${by.text}`);

interface Terminal {
  id: string;
  threadId: string;
  folder: string;
  pty: IPty;
  number: number;
  /** What runs in it; the shell's own name when nothing else does. */
  program: string;
  kept: string[];
  keptSize: number;
  screens: Set<Screen>;
  pending: string;
  batch: NodeJS.Timeout | undefined;
  quiet: NodeJS.Timeout | undefined;
  held: NodeJS.Timeout | undefined;
  /** Enter was pressed: once it is quiet again, files may be different. */
  entered: boolean;
  /** The line being typed, and whether the user said goodbye with it: the shell then ends with the code of whatever ran before. */
  line: string;
  leaving: boolean;
  /** What is written into it once its shell is ready. */
  first: string | null;
  /** Which program of the preview it was opened for. */
  about: string | null;
  /** The folder its last command was for. */
  at: string;
  ended: Promise<void>;
  code: number | null | undefined;
}

/** Real shells of the user in a chat's folder. Kept in memory only: nothing of them goes into the database, a log or to an agent. */
export class Terminals {
  private readonly deps: { /** What goes first in PATH, so `python` is the one of the folder it is typed in. */ pythonsIn?: (folder: string) => string; /** It is a copy of a repo: no Python of the user's folder is handed on by name. */ isCopy?: (threadId: string) => boolean; /** Written on top of a new one. */ says?: (folder: string) => string; store: ChatStore; files: ChatFiles; changes: Changes; /** Somebody opened or closed a terminal in this chat. */ used?: (threadId: string) => void; shell?: { command: string; args: string[] } };
  private readonly all = new Map<string, Terminal>();

  constructor(deps: Terminals["deps"]) {
    this.deps = deps;
  }

  list(threadId: string): TerminalInfo[] {
    return [...this.all.values()].filter((t) => t.threadId === threadId).map((t) => ({ id: t.id, number: t.number, program: this.programOf(t), busy: this.isBusy(t), over: t.code !== undefined }));
  }

  async open(threadId: string, cols: number, rows: number, by: ByHand | null = null): Promise<{ id: string }> {
    const { store, files } = this.deps;
    const thread = store.getThread(threadId);
    if (!thread) throw threadNotFound();
    if (thread.archivedAt !== null) throw new AppError("conflict", "This chat is in the archive. Bring it back to use its terminal.");
    const folder = files.folderOf(threadId);
    const mine = [...this.all.values()].filter((t) => t.threadId === threadId);
    const about = by && aboutOf(by);
    // Pressed again: the same one, when nothing runs in it.
    const before = about === null ? undefined : mine.find((t) => t.about === about && t.code === undefined && SHELLS.test(this.programOf(t)));
    if (before && by) {
      if (before.first === null) {
        // Whatever stands in the line goes first.
        before.pty.write(`${isWindows() ? "\x1b" : "\x05\x15"}${before.at === by.cwd ? "" : goTo(this.programOf(before), by.cwd)}${by.text}${by.run ? "\r" : ""}`);
        before.entered ||= by.run;
        before.at = by.cwd;
      }
      return { id: before.id };
    }
    if (mine.length >= MAX_PER_CHAT) throw new AppError("conflict", `${MAX_PER_CHAT} terminals are open in this chat. Close one first.`);
    const { command, args } = this.deps.shell ?? { command: shellOf(), args: argsOf(shellOf(), this.deps.pythonsIn?.(folder)) };
    const base = this.deps.isCopy?.(threadId) === true ? withoutPython(cleanEnv()) : cleanEnv();
    const t = await this.begin(threadId, folder, command, args, withFirst(base, command, this.deps.pythonsIn?.(folder), folder), cols, rows, this.deps.says?.(folder) || null, by);
    if (by) setTimeout(() => this.begun(t), FIRST_MS).unref();
    this.deps.used?.(threadId);
    return { id: t.id };
  }

  /** One command of the app's own in the user's shell, as if typed there; only one at a time under this name. `ended` = with its code. */
  async run(name: string, line: string, folder: string, cols: number, rows: number): Promise<{ id: string; ended: Promise<number | null> }> {
    await this.closeOf(name);
    const env = cleanEnv();
    const t = await this.begin(name, folder, shellOf(), runArgs(shellOf(), line), withPath(env, withInstalled(env, homedir())) as Record<string, string>, cols, rows, null);
    return { id: t.id, ended: t.ended.then(() => t.code ?? null) };
  }

  /** A program of the app's own with its arguments, several under one name: a shell on a server. */
  async start(name: string, { command, args, env = {}, cols, rows }: { command: string; args: string[]; env?: NodeJS.ProcessEnv; cols: number; rows: number }): Promise<{ id: string }> {
    if (this.list(name).length >= MAX_PER_CHAT) throw new AppError("conflict", `${MAX_PER_CHAT} terminals are open here. Close one first.`);
    const given = Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined);
    const t = await this.begin(name, homedir(), command, args, { ...cleanEnv(), ...Object.fromEntries(given), TERM: "xterm-256color" }, cols, rows, null);
    return { id: t.id };
  }

  private async begin(threadId: string, folder: string, command: string, args: string[], env: Record<string, string>, cols: number, rows: number, first: string | null, by: ByHand | null = null): Promise<Terminal> {
    const { changes } = this.deps;
    let pty: IPty;
    try {
      const { spawn } = await loadPty();
      pty = spawn(command, args, { name: "xterm-256color", cwd: by?.cwd ?? folder, cols: clamp(cols), rows: clamp(rows), env: { ...env, ...by?.env } });
    } catch (err) {
      console.error("no terminal", err);
      throw new AppError("internal", "The terminal could not be started. Close some programs, then try again.");
    }
    let over!: () => void;
    const numbers = new Set([...this.all.values()].filter((t) => t.threadId === threadId).map((t) => t.number));
    let number = 1;
    while (numbers.has(number)) number += 1;
    const t: Terminal = { id: randomUUID(), threadId, folder, pty, number, program: nameOf(command), kept: first ? [first] : [], keptSize: first?.length ?? 0, screens: new Set(), pending: "", batch: undefined, quiet: undefined, held: undefined, entered: false, line: "", first: by && `${by.text}${by.run ? "\r" : ""}`, about: by && aboutOf(by), at: by?.cwd ?? folder, leaving: false, ended: new Promise((r) => (over = r)), code: undefined };
    this.all.set(t.id, t);
    pty.onData((data) => this.data(t, data));
    pty.onExit(({ exitCode }) => {
      this.flush(t);
      t.code = exitCode;
      for (const s of t.screens) s.ended(exitCode);
      over();
      changes.tell("terminals");
      changes.tell("files");
      // Typed "exit": it is done with. One that failed stays to be read.
      if (exitCode === 0 || t.leaving) this.forget(t);
    });
    changes.tell("terminals");
    return t;
  }

  /** Null = there is no such terminal (any more). Gives back what the page can do with it. */
  attach(threadId: string, id: string, screen: Screen): { type(data: string): void; resize(cols: number, rows: number): void; leave(): void } | null {
    const t = this.all.get(id);
    if (!t || t.threadId !== threadId) return null;
    this.flush(t);
    screen.size(t.pty.cols, t.pty.rows);
    screen.out(t.kept.join(""));
    if (t.code !== undefined) screen.ended(t.code);
    else t.screens.add(screen);
    return {
      type: (data) => {
        if (t.code !== undefined) return;
        if (data.includes("\r")) t.entered = true;
        const lines = (t.line + data).split("\r");
        t.line = lines.at(-1)!.slice(-200);
        if (lines.length > 1) t.leaving = /^\s*(exit|logout)\s*$/.test(lines.at(-2)!);
        else if (data === "\x04") t.leaving = true;
        t.pty.write(data);
      },
      resize: (cols, rows) => {
        const [c, r] = [clamp(cols), clamp(rows)];
        if (t.code !== undefined || (c === t.pty.cols && r === t.pty.rows)) return;
        t.pty.resize(c, r);
        for (const s of t.screens) s.size(c, r);
      },
      leave: () => void t.screens.delete(screen),
    };
  }

  async close(threadId: string, id: string): Promise<void> {
    const t = this.all.get(id);
    if (t && t.threadId === threadId) await this.end(t);
  }

  /** The chat goes into the archive or away. */
  async closeOf(threadId: string): Promise<void> {
    await Promise.all([...this.all.values()].filter((t) => t.threadId === threadId).map((t) => this.end(t)));
  }

  /** The shells of all that are open. */
  pids(): number[] {
    return [...this.all.values()].filter((t) => t.code === undefined).map((t) => t.pty.pid);
  }

  /** How many are open in this folder. */
  countIn(folder: string): number {
    return [...this.all.values()].filter((t) => t.folder === realPath(folder) && t.code === undefined).length;
  }

  /** The folder is taken away. */
  async closeIn(folder: string): Promise<void> {
    await Promise.all([...this.all.values()].filter((t) => t.folder === realPath(folder)).map((t) => this.end(t)));
  }

  async stop(): Promise<void> {
    await Promise.all([...this.all.values()].map((t) => this.end(t)));
  }

  // ----------

  private data(t: Terminal, data: string): void {
    t.pending += data;
    t.batch ??= setTimeout(() => this.flush(t), BATCH_MS);
    clearTimeout(t.quiet);
    t.quiet = setTimeout(() => this.calm(t), QUIET_MS);
    t.quiet.unref();
  }

  private flush(t: Terminal): void {
    clearTimeout(t.batch);
    t.batch = undefined;
    if (t.pending === "") return;
    const data = t.pending;
    t.pending = "";
    t.kept.push(data);
    t.keptSize += data.length;
    while (t.keptSize > KEEP && t.kept.length > 1) t.keptSize -= t.kept.shift()!.length;
    for (const s of t.screens) s.out(data);
    this.hold(t);
  }

  /** A program can write faster than a page can draw. */
  private hold(t: Terminal): void {
    if (t.held || ![...t.screens].some((s) => s.waiting > MAX_WAITING)) return;
    t.pty.pause();
    t.held = setInterval(() => {
      if (t.code === undefined && [...t.screens].some((s) => s.waiting > MAX_WAITING / 4)) return;
      clearInterval(t.held);
      t.held = undefined;
      if (t.code === undefined) t.pty.resume();
    }, 50);
  }

  /** Its shell has said hello. Not when the user was faster. */
  private begun(t: Terminal): void {
    const text = t.first;
    t.first = null;
    if (text === null || t.code !== undefined || t.line !== "") return;
    t.pty.write(text);
    if (text.endsWith("\r")) t.entered = true;
  }

  private calm(t: Terminal): void {
    if (t.code !== undefined) return;
    this.begun(t);
    const before = t.program;
    if (this.programOf(t) !== before) this.deps.changes.tell("terminals");
    // Git's own folder is not watched, and a commit made here should be seen.
    if (t.entered) this.deps.changes.tell("files");
    t.entered = false;
  }

  private programOf(t: Terminal): string {
    if (t.code === undefined) t.program = nameOf(t.pty.process || t.program).replace(/^-/, "");
    return t.program;
  }

  private isBusy(t: Terminal): boolean {
    const { command } = this.deps.shell ?? { command: shellOf() };
    return t.code === undefined && this.programOf(t) !== nameOf(command);
  }

  /** Asks first, as closing a window does; then everything that was started in it ends. */
  private async end(t: Terminal): Promise<void> {
    if (t.code === undefined) {
      // Asked before: once its shell is gone, a program can no longer be told apart from others.
      const started = await this.startedIn(t);
      try {
        if (t.held) t.pty.resume();
        // Windows has no signals: what runs in it is ended first, and then its console closes.
        if (isWindows()) {
          killTrees([t.pty.pid]);
          t.pty.kill();
        } else t.pty.kill("SIGHUP");
      } catch {
        // just ended by itself
      }
      const late = setTimeout(() => killAll(started), END_MS);
      await Promise.race([t.ended, new Promise((r) => setTimeout(r, END_MS + 1000).unref())]);
      clearTimeout(late);
      killAll(started);
    }
    this.forget(t);
  }

  private async startedIn(t: Terminal): Promise<number[]> {
    if (isWindows()) return [t.pty.pid];
    const tty = (await exec("ps", ["-o", "tty=", "-p", String(t.pty.pid)])).stdout.trim();
    if (!/^tty|^pts/.test(tty)) return [t.pty.pid];
    const r = await exec("ps", ["-t", tty, "-o", "pid="]);
    return r.stdout.split("\n").map(Number).filter((n) => n > 1 && n !== process.pid);
  }

  private forget(t: Terminal): void {
    clearTimeout(t.batch);
    clearTimeout(t.quiet);
    clearInterval(t.held);
    if (!this.all.delete(t.id)) return;
    this.deps.used?.(t.threadId);
    this.deps.changes.tell("terminals");
  }
}

function killAll(pids: readonly number[]): void {
  if (isWindows()) return killTrees(pids);
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // gone
    }
  }
}

/** What a shell is called, without its folder. */
const nameOf = (path: string): string => (isWindows() ? path.split(/[\\/]/) : path.split("/")).at(-1)!;
const SHELLS = /^(sh|bash|zsh|fish|dash|ksh|pwsh\.exe|powershell\.exe|cmd\.exe)$/;
const isPowerShell = (shell: string) => /^(pwsh|powershell)(\.exe)?$/i.test(nameOf(shell));
/** One line in the user's shell, and it ends after it. PowerShell past its script rule: npm and what it installs start as .ps1 there, which Windows blocks unless allowed. */
const runArgs = (shell: string, line: string): string[] => (!isWindows() ? ["-l", "-i", "-c", line] : isPowerShell(shell) ? ["-NoLogo", "-ExecutionPolicy", "Bypass", "-Command", line] : ["/d", "/s", "/c", line]);
/** Typed before a command so it runs in another folder. */
const goTo = (shell: string, folder: string): string => (!isWindows() ? `cd ${inShell(folder)} && ` : isPowerShell(shell) ? `Set-Location -LiteralPath '${folder.replaceAll("'", "''")}'; ` : `cd /d "${folder}" & `);
const clamp = (n: number) => Math.max(2, Math.min(1000, Math.floor(n) || 80));
const shellOf = () => {
  if (isWindows()) return windowsShell();
  const own = process.env.SHELL;
  return own && existsSync(own) ? own : ["/bin/zsh", "/bin/bash", "/bin/sh"].find((s) => existsSync(s))!;
};

/** As in a window of its own: without what Z7 Code and what started it put in. */
export function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(npm_|PNPM_|Z7_|FAKE_|INIT_CWD$|NODE_TEST_CONTEXT$|NODE_OPTIONS$)/.test(k)) env[k] = v;
  return { ...(env.LANG || env.LC_ALL ? {} : { LANG: "en_US.UTF-8" }), ...env, TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "z7-code" };
}

/**
 * Programs of the packages of the folder one is in (`vite`, `tsc`), going up to the chat's folder. They come last in PATH:
 * an agent can write in there, and nothing of it may stand in for `git` or `ls`.
 */
const NODE_ZSH = `_z7_node() {
  emulate -L zsh
  local d=$PWD
  local -a now
  now=("\${(@)path:#$Z7_ROOT*/node_modules/.bin}")
  while [[ $d == "$Z7_ROOT" || $d == "$Z7_ROOT"/* ]]; do [[ -d $d/node_modules/.bin ]] && now+=("$d/node_modules/.bin"); d=\${d:h}; done
  [[ "$now" == "$path" ]] || path=("\${(@)now}")
}
typeset +x Z7_ROOT
precmd_functions+=(_z7_node)
chpwd_functions+=(_z7_node)
`;
const NODE_BASH = `_z7_node() {
  local d=$PWD now= x IFS=:
  for x in $PATH; do case "$x" in "$Z7_ROOT"*/node_modules/.bin) ;; *) now="$now:$x" ;; esac; done
  while [ "$d" = "$Z7_ROOT" ] || [ "\${d#"$Z7_ROOT"/}" != "$d" ]; do [ -d "$d/node_modules/.bin" ] && now="$now:$d/node_modules/.bin"; d=\${d%/*}; done
  [ "\${now#:}" = "$PATH" ] || PATH=\${now#:}
}
export -n Z7_ROOT
cd() { builtin cd "$@" && _z7_node; }
PROMPT_COMMAND="_z7_node\${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
`;

/**
 * The user's own shell files put their programs first, so ours have to come after them. zsh looks for its files in
 * ZDOTDIR: ours read the user's own, one by one, and then put the folder in front.
 */
function withFirst(env: Record<string, string>, shell: string, first: string | undefined, root: string): Record<string, string> {
  if (first === undefined) return env;
  // No shell files to go through: PowerShell and cmd.exe take the PATH as it is given.
  if (isWindows()) return { ...env, PATH: [first, env.PATH ?? "", join(root, "node_modules", ".bin")].filter(Boolean).join(delimiter) };
  const now = { ...env, PATH: `${first}${delimiter}${env.PATH ?? ""}${delimiter}${join(root, "node_modules", ".bin")}`, ...(/\/(zsh|bash)$/.test(shell) ? { Z7_ROOT: root } : {}) };
  if (!shell.endsWith("/zsh")) return now;
  const at = `${first}.zsh`;
  mkdirSync(at, { recursive: true });
  for (const name of [".zshenv", ".zprofile", ".zshrc", ".zlogin"]) {
    // Between two of them the user's own folder is back, so what their files look up is right.
    const text = `ZDOTDIR=$Z7_ZDOTDIR\n[ -f "$ZDOTDIR/${name}" ] && . "$ZDOTDIR/${name}"\nZ7_ZDOTDIR=$ZDOTDIR\n${name === ".zlogin" ? `path=(${JSON.stringify(first)} \${path:#${first}})\n${env.ZDOTDIR === undefined ? "unset ZDOTDIR" : ":"}\nunset Z7_ZDOTDIR\n${NODE_ZSH}` : `ZDOTDIR=${JSON.stringify(at)}\n`}`;
    if (!existsSync(join(at, name)) || readFileSync(join(at, name), "utf8") !== text) writeFileSync(join(at, name), text);
  }
  return { ...now, Z7_ZDOTDIR: env.ZDOTDIR ?? env.HOME ?? "", ZDOTDIR: at };
}
const argsOf = (shell: string, first: string | undefined): string[] => {
  if (isWindows()) return isPowerShell(shell) ? ["-NoLogo"] : [];
  if (first === undefined) return ["-l"];
  if (shell.endsWith("/fish")) return ["-l", "-C", `set -gx PATH '${first}' $PATH`];
  if (!shell.endsWith("/bash")) return ["-l"];
  // bash takes a file of ours only when it is no login shell, so it reads what a login would.
  const file = `${first}.bash`;
  writeFileSync(file, `[ -f /etc/profile ] && . /etc/profile\nfor f in ~/.bash_profile ~/.bash_login ~/.profile; do [ -f "$f" ] && . "$f" && break; done\nexport PATH='${first}':"$PATH"\n${NODE_BASH}`);
  return ["--init-file", file, "-i"];
};

/** Started from a terminal with a Python environment on, the app would hand the one of the user's folder on to a copy. */
function withoutPython({ VIRTUAL_ENV, VIRTUAL_ENV_PROMPT: _, ...env }: Record<string, string>): Record<string, string> {
  if (VIRTUAL_ENV === undefined) return env;
  if (isWindows()) return { ...env, PATH: (env.PATH ?? "").split(delimiter).filter((p) => p !== join(VIRTUAL_ENV, "Scripts")).join(delimiter) };
  return { ...env, PATH: (env.PATH ?? "").split(delimiter).filter((p) => p !== join(VIRTUAL_ENV, "bin")).join(delimiter) };
}

let loading: Promise<typeof import("node-pty")> | undefined;
/** Loaded when the first terminal opens. Its small helper comes without the right to run. */
function loadPty(): Promise<typeof import("node-pty")> {
  loading ??= (async () => {
    const helper = join(dirname(createRequire(import.meta.url).resolve("node-pty/package.json")), "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper");
    if (existsSync(helper) && (statSync(helper).mode & 0o111) === 0) chmodSync(helper, 0o755);
    const loaded = await import("node-pty");
    return (loaded as unknown as { default?: typeof loaded }).default ?? loaded;
  })();
  loading.catch(() => (loading = undefined));
  return loading;
}
