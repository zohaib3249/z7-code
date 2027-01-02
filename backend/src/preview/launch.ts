import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { system } from "../system/index.ts";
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
  /** The tasks before it, in order. With no programs they start everything themselves. */
  steps: string[];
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

/** What stands for `${input:…}`, and the settings of the folder for `${config:…}`. */
interface Inputs {
  given: Map<string, string>;
  settings: Raw;
}
/** An input nobody is asked for has its default, or the first of its choices. */
function inputsOf(raw: Raw, file: string): Inputs {
  const settings = parseLoose(readSmall(join(dirname(file), "settings.json")));
  const first = (i: Raw) => (i.type === "pickString" && Array.isArray(i.options) ? (isRaw(i.options[0]) ? str(i.options[0].value) : str(i.options[0])) : null);
  return { given: new Map((Array.isArray(raw.inputs) ? raw.inputs.filter(isRaw) : []).map((i) => [str(i.id) ?? "", str(i.default) ?? first(i) ?? ""])), settings: isRaw(settings) ? settings : {} };
}

/** Something in it is only known while a person looks at the editor. */
class Asks extends Error {}

/** Names between `${}`, for a launch file in `workspace`. `${env:X}` stays until the program starts, so its value is nowhere to be seen. */
function fill(text: string, workspace: string, inputs: Inputs): string {
  return text.replace(/\$\{([^}]+)\}/g, (all, name: string) => {
    const [kind, ...more] = name.split(":");
    const rest = more.join(":");
    if (kind === "workspaceFolder" || kind === "workspaceRoot") return rest === "" || rest === basename(workspace) ? workspace : join(workspace, rest);
    if (name === "cwd" || name === "fileWorkspaceFolder") return workspace;
    if (name === "workspaceFolderBasename" || name === "workspaceRootFolderName") return basename(workspace);
    if (name === "userHome") return homedir();
    if (name === "pathSeparator" || name === "/") return "/";
    if (kind === "env") return all;
    if (kind === "input" && inputs.given.get(rest)) return inputs.given.get(rest)!;
    if (kind === "config" && /^(string|number|boolean)$/.test(typeof inputs.settings[rest])) return fill(String(inputs.settings[rest]), workspace, { ...inputs, settings: {} });
    if (name === "command:python.interpreterPath") return "python";
    throw new Asks(name);
  });
}
export const fillEnv = (text: string, env: Record<string, string | undefined>): string => text.replace(/\$\{env:([^}]+)\}/g, (_, name: string) => env[name] ?? "");

/** Quotes and spaces, no more: what else a shell would do needs one. */
function split(text: string): string[] {
  return [...text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
}

/** What launch.json and tasks.json set for this system only: "osx", "windows" or "linux". */
const OWN = system.places.editorKey;

function programOf(c: Raw, workspace: string, inputs: Inputs): LaunchProgram | LeftOut["why"] {
  const own = { ...c, ...(isRaw(c[OWN]) ? c[OWN] : {}) } as Raw;
  const type = str(own.type) ?? "";
  if (own.request === "attach") return "attach";
  const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? fill(String(v), workspace, inputs) : null);
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => text(x) ?? "") : typeof v === "string" ? split(text(v)!) : []);
  try {
    const base = {
      name: str(own.name) ?? "",
      cwd: text(own.cwd) ?? workspace,
      python: null,
      env: Object.fromEntries([...(Array.isArray(own.environment) ? own.environment.filter(isRaw).map((e) => [str(e.name) ?? "", e.value] as const) : []), ...Object.entries(isRaw(own.env) ? own.env : {})].flatMap(([k, v]) => (v === null ? [] : [[k, text(v) ?? String(v)]]))),
      envFile: text(own.envFile),
      opens: null,
      serves: isRaw(own.serverReadyAction) || isRaw(own.launchBrowser) || own.django === true && /runserver/.test(JSON.stringify(own.args ?? "")),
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
      return command ? { ...base, kind: "node", words: /[&|;<>`$()]/.test(command) ? system.places.scriptLine(command, "/bin/sh").flat() : split(command) } : "kind";
    }
    if (/^(chrome|pwa-chrome|msedge|pwa-msedge|firefox|safari)$/.test(type)) {
      const url = text(own.url) ?? "";
      const port = /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::(\d+))?/.exec(url);
      return port ? { ...base, kind: "other", words: null, opens: Number(port[1] ?? 80) } : "kind";
    }
    const program = text(own.program);
    const run = (words: string[]) => (words.some((w) => w === "") ? "kind" as const : { ...base, kind: "other" as const, words });
    if (type === "go") {
      if (own.mode === "exec") return program ? run([program, ...list(own.args)]) : "kind";
      if (own.mode === "test") return "kind";
      const at = program ?? workspace;
      const folder = at.endsWith(".go") ? dirname(at) : at;
      if (own.cwd === undefined) base.cwd = folder;
      const what = relative(base.cwd, at);
      return run(["go", "run", ...list(own.buildFlags), what === "" ? "." : `./${what}`, ...list(own.args)]);
    }
    if (type === "php") return program !== null || own.runtimeArgs !== undefined ? run(["php", ...list(own.runtimeArgs), ...(program === null ? [] : [program]), ...list(own.args)]) : "kind";
    if (/^(ruby|rdbg|ruby_lsp)$/i.test(type)) {
      const script = text(own.script);
      const bundle = own.useBundler === true ? ["bundle", "exec"] : [];
      if (script !== null) return run([...bundle, ...list(own.command ?? "ruby"), script, ...list(own.args)]);
      return program === null ? "kind" : run([...bundle, ...(/\s/.test(program) ? split(program) : ["ruby", program]), ...list(own.args)]);
    }
    if (/^(coreclr|clr|dotnet)$/.test(type)) {
      const project = text(own.projectPath);
      if (project !== null) return run(["dotnet", "run", "--project", project, ...(list(own.args).length > 0 ? ["--", ...list(own.args)] : [])]);
      return program === null ? "kind" : run([...(program.endsWith(".dll") ? ["dotnet"] : []), program, ...list(own.args)]);
    }
    if (/^(lldb|lldb-dap|cppdbg|cppvsdbg|codelldb|gdb)$/.test(type)) {
      const cargo = isRaw(own.cargo) ? list(own.cargo.args) : [];
      if (cargo.length > 0 && program === null) return cargo[0] === "test" || cargo.includes("--no-run") ? "kind" : run(["cargo", "run", ...cargo.filter((w) => !/^(build|run|b|r)$/.test(w)), ...(list(own.args).length > 0 ? ["--", ...list(own.args)] : [])]);
      return program === null ? "kind" : run([program, ...list(own.args)]);
    }
    if (type === "dart") {
      if (!/^\s+sdk:\s*flutter/m.test(readSmall(join(base.cwd, "pubspec.yaml")))) return program === null ? "kind" : run(["dart", "run", program, ...list(own.args)]);
      return { ...base, kind: "other", serves: true, words: ["flutter", "run", "-d", "web-server", "--web-port", "{port}", ...(program === null ? [] : ["-t", program])] };
    }
    if (type === "bashdb") return program === null ? "kind" : run(["bash", program, ...list(own.args)]);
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
  const inputs = inputsOf(raw, file);
  const byName = new Map<string, { program: LaunchProgram | LeftOut["why"]; steps: string[] }>();
  const seen = new Map<string, number>();
  const nameOf = (name: string) => {
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n === 1 ? name : `${name} (${n})`;
  };
  for (const c of Array.isArray(raw.configurations) ? raw.configurations.filter(isRaw) : []) {
    const given = str(c.name) ?? "Without a name";
    const program = programOf(c, workspace, inputs);
    const steps = stepsOf(c);
    if (!byName.has(given)) byName.set(given, { program, steps });
    const name = nameOf(given);
    // Nothing to join here without a debugger: what its step starts is what there is.
    if (typeof program === "string" && !(program === "attach" && steps.length > 0)) out.leftOut.push({ name, why: program });
    else if ((c.presentation as Raw | undefined)?.hidden !== true) out.entries.push({ id: `${id}#${name}`, name, programs: typeof program === "string" ? [] : [{ ...program, name }], steps });
  }
  const compounds: LaunchEntry[] = [];
  for (const c of Array.isArray(raw.compounds) ? raw.compounds.filter(isRaw) : []) {
    const name = nameOf(str(c.name) ?? "Without a name");
    const parts = (Array.isArray(c.configurations) ? c.configurations : []).map((p) => byName.get(str(isRaw(p) ? p.name : p) ?? ""));
    const steps = [...new Set([...stepsOf(c), ...parts.flatMap((p) => p?.steps ?? [])])];
    const programs = parts.map((p) => p?.program).filter((p) => typeof p === "object");
    const bad = parts.map((p) => p?.program).find((p) => typeof p === "string" && (p !== "attach" || programs.length + steps.length === 0));
    if (parts.length === 0 || parts.includes(undefined) || bad !== undefined) out.leftOut.push({ name, why: (bad as LeftOut["why"] | undefined) ?? "kind" });
    else compounds.push({ id: `${id}#${name}`, name, programs, steps });
  }
  out.entries.unshift(...compounds);
  return out;
}

const stepsOf = (c: Raw): string[] => {
  const t = c.preLaunchTask;
  const name = isRaw(t) ? (str(t.task) ?? (t.type === "npm" ? `npm: ${str(t.script)}` : null)) : str(t);
  return name === null || name === "" ? [] : [name];
};

/** Tasks of the folder that start something, by their names: what a person would run to have it all up. Not what builds, tests or stops. */
export function startTasks(file: string, known: readonly string[]): string[] {
  const raw = parseLoose(readSmall(file));
  const all = isRaw(raw) && Array.isArray(raw.tasks) ? raw.tasks.filter(isRaw) : [];
  return all.flatMap((t) => {
    const name = str(t.label) ?? str(t.taskName) ?? "";
    const group = isRaw(t.group) ? t.group.kind : t.group;
    const says = /\b(start|run|serve|server|dev|up|launch|stack)\b/i.test(name) && !/\b(stop|kill|build|test|tests|lint|format|install|clean|migrate|deploy|debugger|windows)\b/i.test(name);
    return says && group !== "build" && group !== "test" && t.hide !== true && !known.includes(name) ? [name] : [];
  }).slice(0, 8);
}

export interface Task {
  name: string;
  words: string[];
  cwd: string;
  env: Record<string, string>;
  /** It goes on running, like a watcher. `ready` = what it writes once it is there; null = nobody said. */
  background: { ready: string | null } | null;
}
/** A step by its name, with the ones it needs before. Null = it is of a kind that can't be run here. */
export function readTask(file: string, workspace: string, name: string, shell: string): Task[] | null {
  const raw = parseLoose(readSmall(file));
  const all = isRaw(raw) && Array.isArray(raw.tasks) ? raw.tasks.filter(isRaw) : [];
  const inputs = isRaw(raw) ? inputsOf(raw, file) : { given: new Map<string, string>(), settings: {} };
  const find = (label: string, above: string[]): Task[] | null => {
    const t = all.find((x) => (str(x.label) ?? str(x.taskName)) === label || (x.type === "npm" && `npm: ${str(x.script)}` === label) || (/^\$\{defaultBuildTask\}$/.test(label) && isRaw(x.group) && x.group.kind === "build" && x.group.isDefault === true));
    if (!t || above.includes(label)) return null;
    const own = { ...t, ...(isRaw(t[OWN]) ? t[OWN] : {}) } as Raw;
    const before: Task[] = [];
    for (const d of Array.isArray(own.dependsOn) ? own.dependsOn : own.dependsOn === undefined ? [] : [own.dependsOn]) {
      const more = find(str(d) ?? (isRaw(d) && d.type === "npm" ? `npm: ${str(d.script)}` : ""), [...above, label]);
      if (!more) return null;
      before.push(...more);
    }
    try {
      const text = (v: unknown) => fill(typeof v === "string" ? v : isRaw(v) ? (str(v.value) ?? "") : "", workspace, inputs);
      const options = isRaw(own.options) ? own.options : {};
      const cwd = text(options.cwd) || workspace;
      const env = Object.fromEntries(Object.entries(isRaw(options.env) ? options.env : {}).map(([k, v]) => [k, text(v)]));
      const background = own.isBackground === true ? { ready: readyOf(own.problemMatcher) } : null;
      if (own.type === "npm") return [...before, { name: label, words: ["npm", "run", str(own.script) ?? ""], cwd: str(own.path) ? join(workspace, str(own.path)!) : cwd, env, background }];
      const command = text(own.command);
      if (command === "") return before.length > 0 ? before : null;
      const args = (Array.isArray(own.args) ? own.args : []).map(text);
      if (own.type === "process") return [...before, { name: label, words: [command, ...args], cwd, env, background }];
      if (own.type !== "shell" && own.type !== undefined) return null;
      return [...before, { name: label, words: system.places.lineWords([command, ...args.map((a) => (/^[\w./:=@%+-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`))].join(" "), shell), cwd, env, background }];
    } catch (err) {
      if (err instanceof Asks) return null;
      throw err;
    }
  };
  return find(name, []);
}

/** How a watcher says that it is there. */
function readyOf(matcher: unknown): string | null {
  for (const m of Array.isArray(matcher) ? matcher : [matcher]) {
    if (typeof m === "string" && /tsc|watch/.test(m)) return "Watching for file changes|Found \\d+ errors?|compiled|built in";
    const end = isRaw(m) && isRaw(m.background) ? m.background.endsPattern : null;
    const text = isRaw(end) ? str(end.regexp) : str(end);
    if (text) return text;
  }
  return null;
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

export const hasLaunch = (folder: string): boolean => ["launch.json", "tasks.json"].some((f) => existsSync(join(folder, ".vscode", f)));
