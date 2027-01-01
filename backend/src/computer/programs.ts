import { readdir } from "node:fs/promises";
import { cpus, homedir } from "node:os";
import { basename, join } from "node:path";
import type { AppRow, ProgramRow, ProgramsView } from "../../../shared/computer.ts";
import { AppError } from "../lib/errors.ts";
import { exec } from "../lib/exec.ts";

const LATE_MS = 8000;
/** So long a program has to end when it is asked to, before the user is told that it still runs. */
const ENDS_MS = 4000;
const LOOK_MS = 250;
/** One that something else keeps running is back within this time. */
const BACK_MS = 1500;
/** Several pages and the look after each click share one reading. */
const FRESH_MS = 1500;

/** What it needs of the Mac. For tests and for trying things out it is made up. */
export interface Mac {
  /** What a program of macOS says. Null = it failed. */
  read(command: string, args: string[]): Promise<string | null>;
  /** The same for what changes something. */
  act(command: string, args: string[]): Promise<boolean>;
  /** False = it is gone already, or not ours to end. */
  signal(pid: number, signal: "SIGTERM" | "SIGKILL"): boolean;
  wait(ms: number): Promise<void>;
}

const read: Mac["read"] = async (command, args) => {
  const r = await exec(command, args, { timeoutMs: LATE_MS, env: { ...process.env, LC_ALL: "C" } });
  // `lsof` ends with 1 when there was one process it could not look into.
  return r.code === 0 || (command.endsWith("lsof") && r.code === 1) ? r.stdout : null;
};
export const realMac: Mac = {
  read,
  act: async (command, args) => (await exec(command, args, { timeoutMs: LATE_MS })).code === 0,
  signal: (pid, signal) => {
    try {
      return process.kill(pid, signal);
    } catch {
      return false;
    }
  },
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
};
/** For trying things out: shows what really runs, and does nothing to it. */
export const onlyLooks: Mac = { ...realMac, act: async () => true, signal: () => true };

export interface Proc {
  pid: number;
  parent: number;
  uid: number;
  cpu: number;
  /** Bytes. */
  memory: number;
  started: string;
  path: string;
}
interface Program extends ProgramRow {
  procs: Proc[];
  /** Its folder ending in .app. */
  app: string | null;
  /** What macOS calls the service that keeps it running. */
  label: string | null;
}

const PS_ARGS = ["-axo", "pid=,ppid=,uid=,pcpu=,rss=,lstart=,comm="];
const PS = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.+?)\s*$/gm;
export const readProcs = (said: string): Proc[] => [...said.matchAll(PS)].map((m) => ({ pid: Number(m[1]), parent: Number(m[2]), uid: Number(m[3]), cpu: Number(m[4]), memory: Number(m[5]) * 1024, started: m[6]!, path: m[7]! }));

const readArgs = (said: string) => new Map([...said.matchAll(/^\s*(\d+)\s+(.*)$/gm)].map((m) => [Number(m[1]), m[2]!]));
/** Pid → the ports it listens on. */
export function readPorts(said: string): Map<number, number[]> {
  const out = new Map<number, number[]>();
  let pid = 0;
  for (const line of said.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    const port = line.startsWith("n") ? Number(/:(\d+)$/.exec(line)?.[1]) : 0;
    if (port > 0 && !out.get(pid)?.includes(port)) out.set(pid, [...(out.get(pid) ?? []), port]);
  }
  return out;
}
/** Pid → label of the services the user or a program added; those of macOS and of open apps are left out. */
export const readServices = (said: string): Map<number, string> => new Map([...said.matchAll(/^(\d+)\t\S+\t(\S+)$/gm)].filter((m) => !/^(com\.apple\.|application\.)/.test(m[2]!)).map((m) => [Number(m[1]), m[2]!]));
/** Folders of the apps that stand in the Dock. */
export const readInDock = (said: string): Set<string> =>
  new Set(said.split(/^\s*\d+\) /m).flatMap((one) => (/type="Foreground"/.test(one) ? (/bundle path="([^"]+)"/.exec(one)?.[1] ?? []) : [])));

/** The outermost .app it is in. Python and the like are an .app inside of a framework, and are no app to the user. */
export function appOf(path: string): string | null {
  const app = /^(\/.*?\.app)\//.exec(path)?.[1] ?? null;
  return app === null || app.includes(".framework/") || app.startsWith("/System/Library/") ? null : app;
}
/** Never listed. Its own apps are, once they are open. */
const MACOS = /^\/(System|usr\/(libexec|sbin)|sbin|Library\/Apple)\/|\/(ssh-agent|login|tmux)$|^\(/;
/** Shells and tools: they stand between a program and what it belongs to. */
const TOOL = /^\/(usr\/bin|bin)\/|^-?(zsh|bash|sh|login)$|\/(zsh|bash|sh)$/;
/** Less than this and without a port or service, nobody looks for it. */
const TINY = 3 * 1024 * 1024;
export const RUNS_OTHERS = /^(node|python[\d.]*|ruby|java|bun|deno|perl|php|npm|npx|pnpm|yarn|uv)$/i;

/** "server.js (node)". Only the name of the script is taken: what else stands on a command line can be secret. */
export function nameOf(path: string, args: string): string {
  // Some write what they do behind their path. Only this folder of macOS has a space in many paths.
  const name = basename(path.replace("/Application Support/", "/ApplicationSupport/").split(" ")[0]!);
  if (!RUNS_OTHERS.test(name)) return name;
  const rest = args.startsWith(path) ? args.slice(path.length) : args.replace(/^\S+/, "");
  const script = /(?:^|\s)-m\s+([\w.]+)/.exec(rest)?.[1] ?? /(?:^|[\s/])([\w@.-]+)\.(?:[cm]?[jt]s|py|rb|jar|php|pl)(?=\s|$)/.exec(rest)?.[0].replace(/^[\s/]+/, "") ?? /\/\.bin\/([\w.-]+)/.exec(rest)?.[1];
  return script ? `${script} (${name})` : name;
}

/** Those that have to be gone for it to be over. An app can leave a small helper behind. */
function mainsOf({ app, procs }: Pick<Program, "app" | "procs">): Proc[] {
  if (app === null) return procs;
  const roots = procs.filter((p) => !procs.some((q) => q.pid === p.parent));
  const own = roots.filter((p) => p.path.startsWith(`${app}/Contents/MacOS/`));
  return own.length > 0 ? own : roots;
}

/** What the page of programs asks for, on a Mac and on Windows (programsWindows.ts). */
export type Controls = Pick<Programs, "view" | "apps" | "end" | "open" | "setVolume" | "rest">;

/** What runs on this Mac besides macOS itself, and ending it. Only for the user: no agent gets here without their yes. */
export class Programs {
  private readonly mac: Mac;
  private readonly me: { pid: number; uid: number };
  private last: { at: number; list: Promise<Program[]> } | null = null;

  constructor(mac: Mac, me = { pid: process.pid, uid: process.getuid?.() ?? 0 }) {
    this.mac = mac;
    this.me = me;
  }

  async view(): Promise<ProgramsView> {
    const [list, volume] = await Promise.all([this.list(), this.volume()]);
    return { programs: list.map(({ procs: _procs, app: _app, label: _label, ...row }) => row), volume };
  }

  private list(fresh = false): Promise<Program[]> {
    if (fresh || this.last === null || Date.now() - this.last.at > FRESH_MS) {
      const list = this.look();
      this.last = { at: Date.now(), list };
      list.catch(() => (this.last = null));
    }
    return this.last!.list;
  }

  private async look(): Promise<Program[]> {
    const [ps, args, lsof, launchctl, dock] = await Promise.all([
      this.mac.read("/bin/ps", PS_ARGS),
      this.mac.read("/bin/ps", ["-axwwo", "pid=,args="]),
      this.mac.read("/usr/sbin/lsof", ["-nP", "-a", "-u", String(this.me.uid), "-iTCP", "-sTCP:LISTEN", "-Fpn"]),
      this.mac.read("/bin/launchctl", ["list"]),
      this.mac.read("/usr/bin/lsappinfo", ["list"]),
    ]);
    if (ps === null) throw new AppError("conflict", "What runs on this Mac could not be read. Try again in a moment.");
    const all = readProcs(ps);
    const said = readArgs(args ?? "");
    const ports = readPorts(lsof ?? "");
    const services = readServices(launchctl ?? "");
    const ofMacos = new Set([...(launchctl ?? "").matchAll(/^(\d+)\t\S+\tcom\.apple\./gm)].map((m) => Number(m[1])));
    const inDock = readInDock(dock ?? "");
    const byPid = new Map(all.map((p) => [p.pid, p]));

    const above = new Set<number>();
    for (let p = byPid.get(this.me.pid); p && p.pid > 1 && !above.has(p.pid); p = byPid.get(p.parent)) above.add(p.pid);
    const ours = (p: Proc): boolean => {
      const seen = new Set<number>();
      for (let at: Proc | undefined = p; at && !seen.has(at.pid); at = byPid.get(at.parent)) {
        if (at.pid === this.me.pid) return true;
        seen.add(at.pid);
      }
      return false;
    };

    // One row for a program with all it started. An app is one with its helpers, and what was started inside of it (in a terminal) is not.
    const idOf = new Map<number, string | null>();
    const find = (p: Proc): string | null => {
      if (idOf.has(p.pid)) return idOf.get(p.pid)!;
      idOf.set(p.pid, null);
      const up = byPid.get(p.parent);
      const above = up ? find(up) : null;
      const app = appOf(p.path);
      // Some helpers have a name in place of their path.
      const id = ours(p) ? "z7" : app !== null ? app : above?.endsWith(".app") && p.path.startsWith(basename(above, ".app")) ? above : above !== null && above !== "z7" && !above.endsWith(".app") ? above : p.uid !== this.me.uid || MACOS.test(p.path) || ofMacos.has(p.pid) || (TOOL.test(p.path) && !ports.has(p.pid) && !services.has(p.pid)) ? null : `${p.pid} ${p.started}`;
      idOf.set(p.pid, id);
      return id;
    };
    const groups = new Map<string, Proc[]>();
    for (const p of all) {
      const id = p.uid === this.me.uid ? find(p) : null;
      if (id !== null) groups.set(id, [...(groups.get(id) ?? []), p]);
    }
    for (const [id, procs] of groups) {
      if (id === "z7") continue;
      const hidden = id.endsWith(".app") ? /^\/System\/|\/Safari\.app$/.test(id) && !inDock.has(id) : procs.reduce((n, p) => n + p.memory, 0) < TINY && !procs.some((p) => ports.has(p.pid) || services.has(p.pid));
      if (hidden) groups.delete(id);
    }
    const cores = Math.max(1, cpus().length);
    return [...groups].map(([id, procs]): Program => {
      const app = id.endsWith(".app") ? id : null;
      // The one that started the others first.
      procs.sort((a, b) => Number(procs.some((q) => q.pid === a.parent)) - Number(procs.some((q) => q.pid === b.parent)));
      const names = procs.filter((p) => !TOOL.test(p.path)).map((p) => nameOf(p.path, said.get(p.pid) ?? ""));
      const kind = id !== "z7" && app !== null && inDock.has(app) ? "app" : "background";
      // An open app is asked to quit like any other, also when it has a service beside it.
      const label = id === "z7" || kind === "app" ? null : (procs.map((p) => services.get(p.pid)).find((l) => l !== undefined) ?? null);
      return {
        id,
        name: id === "z7" ? "Z7 Code and its agents" : app !== null ? basename(app, ".app") : (names.find((n) => !RUNS_OTHERS.test(n)) ?? names[0] ?? nameOf(procs[0]!.path, "")),
        kind,
        memory: procs.reduce((n, p) => n + p.memory, 0),
        cpu: Math.min(100, Math.round((procs.reduce((n, p) => n + p.cpu, 0) / cores) * 10) / 10),
        ports: [...new Set(procs.flatMap((p) => ports.get(p.pid) ?? []))].sort((a, b) => a - b),
        since: new Date(procs[0]!.started).toISOString(),
        locked: id === "z7" ? "Ending it here would cut you off. Stop agents in their chats." : procs.some((p) => above.has(p.pid)) ? "Z7 Code runs inside of it, so ending it would close Z7 Code too." : null,
        service: label !== null,
        procs,
        app,
        label,
      };
    }).sort((a, b) => b.memory - a.memory);
  }

  /** `force` = without letting it save. Says what came of it. */
  async end(id: string, force: boolean): Promise<{ said: string; gone: boolean }> {
    const [list, before] = await Promise.all([this.list(true), this.names()]);
    const program = list.find((p) => p.id === id);
    if (!program) return { said: "It is not running any more.", gone: true };
    if (program.locked !== null) throw new AppError("conflict", program.locked);
    const { name, app, label, procs } = program;
    const mains = mainsOf(program);
    if (label !== null) await this.mac.act("/bin/launchctl", ["bootout", `gui/${this.me.uid}/${label}`]);
    if (force) for (const p of procs) this.mac.signal(p.pid, "SIGKILL");
    else if (label === null) {
      // Asked like with Cmd+Q, so it can save or ask first. A signal would end it at once.
      const asked = app !== null && (await this.mac.act("/usr/bin/osascript", ["-l", "JavaScript", "-e", ASK_TO_QUIT, app]));
      if (!asked) for (const p of app === null ? procs : mains) this.mac.signal(p.pid, "SIGTERM");
    }
    if (!(await this.over(mains))) {
      if (force) throw new AppError("conflict", `${name} could not be ended. macOS did not allow it, or it hangs in the system. Restarting the Mac ends it.`);
      return { said: `${name} was asked to quit and still runs. It may be asking on the computer’s screen whether to save. Force quit ends it at once.`, gone: false };
    }
    await this.mac.wait(BACK_MS);
    const [first, now] = [before.get(mains[0]!.pid), await this.names()];
    const back = first !== undefined && [...now].some(([pid, n]) => !before.has(pid) && n === first);
    if (back) return { said: `${name} ended, but another program started it again right away.`, gone: false };
    return { said: label !== null ? `${name} is stopped. It starts again when you next sign in to this Mac.` : `${name} is closed.`, gone: true };
  }
  /** Pid → path and script of all that runs, to know one again that was started anew. */
  private async names(): Promise<Map<number, string>> {
    const [ps, args] = await Promise.all([this.mac.read("/bin/ps", PS_ARGS), this.mac.read("/bin/ps", ["-axwwo", "pid=,args="])]);
    const said = readArgs(args ?? "");
    return new Map(readProcs(ps ?? "").map((p) => [p.pid, `${p.path} ${nameOf(p.path, said.get(p.pid) ?? "")}`]));
  }
  private async over(mains: readonly Proc[]): Promise<boolean> {
    for (let waited = 0; ; waited += LOOK_MS) {
      const now = readProcs((await this.mac.read("/bin/ps", PS_ARGS)) ?? "");
      // Empty = it could not be read, which says nothing.
      if (now.length > 0 && !mains.some((p) => now.some((q) => q.pid === p.pid && q.started === p.started && !q.path.startsWith("(")))) return true;
      if (waited >= ENDS_MS) return false;
      await this.mac.wait(LOOK_MS);
    }
  }

  /** Apps that can be opened, by name. */
  async apps(): Promise<AppRow[]> {
    const folders = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", join(homedir(), "Applications")];
    const all = await Promise.all(folders.map(async (f) => (await readdir(f).catch(() => [])).filter((n) => n.endsWith(".app")).map((n) => ({ path: join(f, n), name: n.slice(0, -4) }))));
    return all.flat().sort((a, b) => a.name.localeCompare(b.name));
  }
  async open(path: string): Promise<{ said: string }> {
    const app = (await this.apps()).find((a) => a.path === path);
    if (!app) throw new AppError("not_found", "This app is not on the computer any more. Reload the page to see what is there.");
    if (!(await this.mac.act("/usr/bin/open", ["-a", app.path]))) throw new AppError("conflict", `${app.name} could not be opened. Try it on the computer itself; macOS may be asking something there.`);
    return { said: `${app.name} is open on the computer.` };
  }

  private async volume(): Promise<ProgramsView["volume"]> {
    const said = await this.mac.read("/usr/bin/osascript", ["-e", "get volume settings"]);
    // A display or speaker with its own control has no volume here.
    const level = /output volume:(\d+)/.exec(said ?? "")?.[1];
    return level === undefined ? null : { level: Number(level), muted: /output muted:true/.test(said!) };
  }
  async setVolume(level: number, muted: boolean): Promise<void> {
    if (!Number.isInteger(level) || level < 0 || level > 100) throw new AppError("bad_request", "Pick a volume from 0 to 100.");
    if (!(await this.mac.act("/usr/bin/osascript", ["-e", `set volume output volume ${level} output muted ${muted}`]))) throw new AppError("conflict", "The volume could not be changed. What the Mac plays through may have its own control.");
  }

  async rest(what: "display" | "sleep"): Promise<void> {
    if (!(await this.mac.act("/usr/bin/pmset", [what === "sleep" ? "sleepnow" : "displaysleepnow"]))) throw new AppError("conflict", what === "sleep" ? "The Mac could not be put to sleep. Try again, or do it on the computer." : "The display could not be switched off. Try again, or do it on the computer.");
  }
}

/** Fails when no such app runs, so a signal is sent instead. */
const ASK_TO_QUIT = `ObjC.import("AppKit");
function run([path]) {
  const all = $.NSWorkspace.sharedWorkspace.runningApplications;
  let asked = false;
  for (let i = 0; i < all.count; i++) {
    const app = all.objectAtIndex(i);
    if (!app.bundleURL.isNil() && ObjC.unwrap(app.bundleURL.path) === path) asked = app.terminate || asked;
  }
  if (!asked) throw new Error("not running");
}`;
