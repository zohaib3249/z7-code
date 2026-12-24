import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { readSmall } from "./environment.ts";

// `.vscode/launch.json` and `tasks.json`, read as plain programs: no debugger, no window. What can't be told as a
// program is left out, and why is said. Values of `env` and `envFile` stay here until the program starts.

export interface LaunchProgram {
  name: string;
  cwd: string;
  /** Null = nothing is started: it only opens the page at `opens`. */
  words: string[] | null;
  kind: "python" | "node" | "other";
  /** The Python it names itself. */
  python: string | null;
  env: Record<string, string>;
  envFile: string | null;
  opens: number | null;
  /** It says itself that it is a server with a page. */
  serves: boolean;
}
export interface LaunchEntry {
  /** Stays the same while its name does. */
  id: string;
  name: string;
  programs: LaunchProgram[];
  /** The step before it. */
  step: string | null;
}
export type LeftOut = { name: string; why: "attach" | "asks" | "kind" };
export interface Launch {
  entries: LaunchEntry[];
  leftOut: LeftOut[];
}

type Raw = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const isRaw = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

/** JSON as VS Code writes it: with comments, and commas at the end. Null = it can't be read. */
export function parseLoose(text: string): unknown {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      const from = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      out += text.slice(from, i + 1);
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else if (c === "}" || c === "]") out = out.replace(/,\s*$/, "") + c;
    else out += c;
  }
  try {
    return JSON.parse(out.replace(/^﻿/, ""));
  } catch {
    return null;
  }
}

/** Something in it is only known while a person looks at the editor. */
class Asks extends Error {}

/** Names between `${}`, for a launch file in `workspace`. `${env:X}` stays until the program starts, so its value is nowhere to be seen. */
function fill(text: string, workspace: string, inputs: Map<string, string>): string {
  return text.replace(/\$\{([^}]+)\}/g, (all, name: string) => {
    const [kind, ...more] = name.split(":");
    const rest = more.join(":");
    if (kind === "workspaceFolder" || kind === "workspaceRoot") return rest === "" || rest === basename(workspace) ? workspace : join(workspace, rest);
    if (name === "cwd" || name === "fileWorkspaceFolder") return workspace;
    if (name === "workspaceFolderBasename" || name === "workspaceRootFolderName") return basename(workspace);
    if (name === "userHome") return homedir();
    if (name === "pathSeparator" || name === "/") return "/";
    if (kind === "env") return all;
    if (kind === "input" && inputs.get(rest)) return inputs.get(rest)!;
    if (name === "command:python.interpreterPath") return "python";
    throw new Asks(name);
  });
}
export const fillEnv = (text: string, env: Record<string, string | undefined>): string => text.replace(/\$\{env:([^}]+)\}/g, (_, name: string) => env[name] ?? "");

/** Quotes and spaces, no more: what else a shell would do needs one. */
function split(text: string): string[] {
  return [...text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
}

function programOf(c: Raw, workspace: string, inputs: Map<string, string>): LaunchProgram | LeftOut["why"] {
  const own = { ...c, ...(process.platform === "darwin" && isRaw(c.osx) ? c.osx : {}), ...(process.platform === "linux" && isRaw(c.linux) ? c.linux : {}) } as Raw;
  const type = str(own.type) ?? "";
  if (own.request === "attach") return "attach";
  const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? fill(String(v), workspace, inputs) : null);
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => text(x) ?? "") : typeof v === "string" ? split(text(v)!) : []);
  try {
    const base = {
      name: str(own.name) ?? "",
      cwd: text(own.cwd) ?? workspace,
      python: null,
      env: Object.fromEntries(Object.entries(isRaw(own.env) ? own.env : {}).flatMap(([k, v]) => (v === null ? [] : [[k, text(v) ?? String(v)]]))),
      envFile: text(own.envFile),
      opens: null,
      serves: isRaw(own.serverReadyAction) || own.django === true && /runserver/.test(JSON.stringify(own.args ?? "")),
    };
    if (!isAbsolute(base.cwd)) base.cwd = join(workspace, base.cwd);
    if (/^(debugpy|python)$/.test(type)) {
      const what = own.module !== undefined ? ["-m", text(own.module)!] : own.program !== undefined ? [text(own.program)!] : null;
      if (!what || what.includes("")) return "kind";
      const python = text(Array.isArray(own.python) ? own.python[0] : (own.python ?? own.pythonPath));
      return { ...base, kind: "python", python: python === "python" ? null : python, words: ["python", ...list(own.pythonArgs), ...what, ...list(own.args)] };
    }
    if (/^(node|pwa-node|node2|bun)$/.test(type)) {
      const program = text(own.program);
      const runtime = text(own.runtimeExecutable) ?? (type === "bun" ? "bun" : "node");
      const words = [runtime === "node" ? "node" : runtime, ...list(own.runtimeArgs), ...(program === null ? [] : [program]), ...list(own.args)];
      return words.length === 1 ? "kind" : { ...base, kind: "node", words };
    }
    if (type === "node-terminal") {
      const command = text(own.command);
      return command ? { ...base, kind: "node", words: /[&|;<>`$()]/.test(command) ? ["/bin/sh", "-c", command] : split(command) } : "kind";
    }
    if (/^(chrome|pwa-chrome|msedge|pwa-msedge|firefox|safari)$/.test(type)) {
      const url = text(own.url) ?? "";
      const port = /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::(\d+))?/.exec(url);
      return port ? { ...base, kind: "other", words: null, opens: Number(port[1] ?? 80) } : "kind";
    }
    return "kind";
  } catch (err) {
    if (err instanceof Asks) return "asks";
    throw err;
  }
}

/** `file` = the launch file; `workspace` = the folder it is for, also when the file itself is read elsewhere. `id` = what its ids begin with. */
export function readLaunch(file: string, workspace: string, id: string): Launch {
  const out: Launch = { entries: [], leftOut: [] };
  const raw = parseLoose(readSmall(file));
  if (!isRaw(raw)) return out;
  const inputs = new Map((Array.isArray(raw.inputs) ? raw.inputs.filter(isRaw) : []).map((i) => [str(i.id) ?? "", str(i.default) ?? ""]));
  const byName = new Map<string, LaunchProgram | LeftOut["why"]>();
  const seen = new Map<string, number>();
  const nameOf = (name: string) => {
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n === 1 ? name : `${name} (${n})`;
  };
  for (const c of Array.isArray(raw.configurations) ? raw.configurations.filter(isRaw) : []) {
    const given = str(c.name) ?? "Without a name";
    const program = programOf(c, workspace, inputs);
    if (!byName.has(given)) byName.set(given, program);
    const name = nameOf(given);
    if (typeof program === "string") out.leftOut.push({ name, why: program });
    else if ((c.presentation as Raw | undefined)?.hidden !== true) out.entries.push({ id: `${id}#${name}`, name, programs: [{ ...program, name }], step: str(c.preLaunchTask) });
  }
  const compounds: LaunchEntry[] = [];
  for (const c of Array.isArray(raw.compounds) ? raw.compounds.filter(isRaw) : []) {
    const name = nameOf(str(c.name) ?? "Without a name");
    const parts = (Array.isArray(c.configurations) ? c.configurations : []).map((p) => byName.get(str(isRaw(p) ? p.name : p) ?? ""));
    const bad = parts.find((p) => typeof p === "string");
    if (parts.length === 0 || parts.includes(undefined) || bad !== undefined) out.leftOut.push({ name, why: (bad as LeftOut["why"] | undefined) ?? "kind" });
    else compounds.push({ id: `${id}#${name}`, name, programs: parts as LaunchProgram[], step: str(c.preLaunchTask) });
  }
  out.entries.unshift(...compounds);
  return out;
}

export interface Task {
  name: string;
  words: string[];
  cwd: string;
  env: Record<string, string>;
}
/** A step by its name, with the ones it needs before. Null = it is of a kind that can't be run here. */
export function readTask(file: string, workspace: string, name: string, shell: string): Task[] | null {
  const raw = parseLoose(readSmall(file));
  const all = isRaw(raw) && Array.isArray(raw.tasks) ? raw.tasks.filter(isRaw) : [];
  const find = (label: string, above: string[]): Task[] | null => {
    const t = all.find((x) => (str(x.label) ?? str(x.taskName)) === label || (x.type === "npm" && `npm: ${str(x.script)}` === label));
    if (!t || above.includes(label)) return null;
    const own = { ...t, ...(process.platform === "darwin" && isRaw(t.osx) ? t.osx : {}) } as Raw;
    const before: Task[] = [];
    for (const d of Array.isArray(own.dependsOn) ? own.dependsOn : own.dependsOn === undefined ? [] : [own.dependsOn]) {
      const more = find(str(d) ?? "", [...above, label]);
      if (!more) return null;
      before.push(...more);
    }
    try {
      const text = (v: unknown) => fill(typeof v === "string" ? v : isRaw(v) ? (str(v.value) ?? "") : "", workspace, new Map());
      const options = isRaw(own.options) ? own.options : {};
      const cwd = text(options.cwd) || workspace;
      const env = Object.fromEntries(Object.entries(isRaw(options.env) ? options.env : {}).map(([k, v]) => [k, text(v)]));
      if (own.type === "npm") return [...before, { name: label, words: ["npm", "run", str(own.script) ?? ""], cwd: str(own.path) ? join(workspace, str(own.path)!) : cwd, env }];
      const command = text(own.command);
      if (command === "") return before.length > 0 ? before : null;
      const args = (Array.isArray(own.args) ? own.args : []).map(text);
      if (own.type === "process") return [...before, { name: label, words: [command, ...args], cwd, env }];
      if (own.type !== "shell" && own.type !== undefined) return null;
      return [...before, { name: label, words: [shell, "-c", [command, ...args.map((a) => (/^[\w./:=@%+-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`))].join(" ")], cwd, env }];
    } catch (err) {
      if (err instanceof Asks) return null;
      throw err;
    }
  };
  return find(name, []);
}

/** For the user, one short line. Null = nothing was left out. */
export function leftOutText(all: readonly LeftOut[]): string | null {
  if (all.length === 0) return null;
  const say = (why: LeftOut["why"], words: (n: number) => string) => {
    const n = all.filter((l) => l.why === why).length;
    return n === 0 ? [] : [words(n)];
  };
  const parts = [...say("attach", (n) => `${n} only join${n === 1 ? "s" : ""} a program that runs already`), ...say("asks", (n) => `${n} need${n === 1 ? "s" : ""} something only the editor knows, like the open file`), ...say("kind", (n) => `${n} ${n === 1 ? "is" : "are"} of a kind that can't be started here`)];
  return `Left out from the launch file: ${parts.join(", ")}.`;
}

export const hasLaunch = (folder: string): boolean => existsSync(join(folder, ".vscode", "launch.json"));
