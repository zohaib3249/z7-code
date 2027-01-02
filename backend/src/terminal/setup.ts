import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { exec } from "../lib/exec.ts";
import { AppError } from "../lib/errors.ts";
import { findProgram, isWindows } from "../lib/onWindows.ts";
import { isFolder, namesIn, readText, secretLine, versionOf } from "../skills/files.ts";
import { tilde } from "../skills/places.ts";
import { add, has, remove } from "./jsonEdit.ts";
import type { TerminalPart, TerminalPlan, TerminalView } from "./types.ts";

const OURS = "terminal-hooks";
const RUN = "run.py";
const EXAMPLE = "settings.example.json";
const TOOL = "connections";
const SERVER = "z7-skills";
const SERVER_FILE = join(import.meta.dirname, "server.ts");
const KEEP_COPIES = 5;

/** In our words; one that is new in the skills repo is described by its own first line. */
const KNOWN: Record<string, { title: string; about: string }> = {
  "session_start.py": { title: "Tell Claude about the repo at the start", about: "Its rules, what a push does there, which repos it is connected to, and its skills." },
  "pre_tool_guard.py": { title: "Stop what must not happen", about: "Claude can’t open files with passwords, push to the main branch or force a push. It holds in every folder, also in your own projects." },
  "post_commit.py": { title: "Ask for a note after a commit", about: "Claude writes down what the next agent has to know, into the skills repo, one file for each branch." },
  "pre_compact.py": { title: "Keep the important things in long chats", about: "When Claude Code sums up a long chat, your limits, the branch and open notes stay in it." },
  [TOOL]: { title: "Look up which repos use a table or stream", about: "A tool that answers from the skills repo. It only reads, and it works while this app is closed." },
};

interface HookCommand {
  type?: string;
  command?: string;
  args?: string[];
  timeout?: number;
}
interface Group {
  matcher?: string;
  hooks?: HookCommand[];
}
type Hooks = Record<string, Group[]>;
/** What of the skills repo runs where, as its own example says. */
interface Offer {
  event: string;
  matcher: string | null;
  script: string;
  timeout: number;
}
interface State {
  /** The skills repo. */
  root: string;
  agreedAt: string | null;
  /** Lists and objects of the settings that were not there before us. */
  made: string[];
  /** The whole file was not there before us. */
  madeFile?: boolean;
}

export interface TerminalDeps {
  dataDir: string;
  root: () => string | null;
  env?: NodeJS.ProcessEnv;
}

/**
 * The hooks and the tool of the skills repo for Claude Code in the terminal. Changes the user's own settings of Claude
 * Code, so: only by a click on what was shown, only our own entries, with a copy of the file beside it. The scripts run
 * from a copy in the app's folder; what a colleague changes in the skills repo runs only after another click.
 */
export class TerminalSetup {
  private readonly deps: TerminalDeps;
  private readonly env: NodeJS.ProcessEnv;
  private python: Promise<string | null> | null = null;

  constructor(deps: TerminalDeps) {
    this.deps = deps;
    this.env = deps.env ?? process.env;
  }

  private get home(): string {
    return join(this.deps.dataDir, OURS);
  }
  private get settingsPath(): string {
    return real(join(this.env.CLAUDE_CONFIG_DIR || join(this.env.HOME || homedir(), ".claude"), "settings.json"));
  }
  /** Where Claude Code keeps the tool servers of the user. */
  private get serversPath(): string {
    return real(join(this.env.CLAUDE_CONFIG_DIR || this.env.HOME || homedir(), ".claude.json"));
  }

  async view(): Promise<TerminalView> {
    const root = this.deps.root();
    const state = this.state();
    const settings = jsonAt(this.settingsPath);
    const servers = jsonAt(this.serversPath);
    const now = root === null ? null : scriptsIn(join(root, "hooks"));
    const agreed = scriptsIn(join(this.home, "scripts"));
    const offers = offersOf(now) ?? [];
    const on = "bad" in settings ? new Set<string>() : new Set(ownScripts(settings.value.hooks));
    const byHand = "bad" in settings ? new Set<string>() : handScripts(settings.value.hooks);
    const broken = "bad" in settings ? settings.bad : settings.value.disableAllHooks === true ? `All hooks are switched off in ${tilde(this.settingsPath)}. Take out “disableAllHooks” there.` : null;
    const python = await this.pythonProblem();
    // One that is on stays in the list when the skills repo has it no more, so it can be switched off.
    const names = [...new Set([...offers.map((o) => o.script), ...on])];
    const parts = names.map((id): TerminalPart => {
      const { title, about } = KNOWN[id] ?? { title: basename(id, ".py").replaceAll("_", " "), about: firstLine(now?.get(id) ?? agreed.get(id) ?? "") };
      const gone = on.has(id) && (!agreed.has(id) || !existsSync(join(this.home, RUN)));
      return { id, title, about, state: on.has(id) ? "on" : byHand.has(id) ? "hand" : "off", problem: broken ?? python ?? (gone ? "Its script is not there any more, so it does nothing. Switch it off and on again." : on.has(id) && !offers.some((o) => o.script === id) && root !== null ? "The skills repo doesn’t have it any more. Switch it off." : null) };
    });
    if (root !== null || ("value" in servers && ownServer(servers.value))) {
      const entry = "value" in servers ? serverIn(servers.value) : undefined;
      const mine = "value" in servers && ownServer(servers.value);
      const args = mine ? (entry!.args as string[]) : [];
      const works = mine && args[0] === SERVER_FILE && args[1] === this.stateFile && existsSync(String(entry!.command));
      parts.push({ id: TOOL, ...KNOWN[TOOL]!, state: mine ? "on" : "off", problem: "bad" in servers ? servers.bad : entry && !mine ? `Claude Code has another tool with the name ${SERVER} already. Remove that one first.` : mine && !works ? "The app or Node.js is in another folder now, so it doesn’t start. Switch it off and on again." : null });
    }
    const running = parts.some((p) => p.state === "on");
    const elsewhere = running && root !== null && state !== null && state.root !== root;
    return {
      settings: tilde(this.settingsPath),
      parts,
      changed: on.size === 0 || now === null || now.size === 0 ? [] : differ(agreed, now),
      agreedAt: on.size === 0 ? null : (state?.agreedAt ?? null),
      moved: elsewhere ? `What is switched on still looks in ${tilde(state!.root)}, but your skills repo is in ${tilde(root!)}.` : running && root === null ? "No skills repo is set, or its folder is gone. What is switched on here does nothing until you choose one, or switch it off." : null,
    };
  }

  /** What switching on exactly these would change. `update` = also take the scripts as they are now. */
  async plan(want: readonly string[], update: boolean): Promise<TerminalPlan> {
    return (await this.prepare(want, update)).plan;
  }

  async apply(want: readonly string[], update: boolean, version: string): Promise<void> {
    const wantsTool = want.includes(TOOL);
    const free = wantsTool || this.hasTool() ? await lock(this.serversPath) : () => {};
    try {
      const { plan, settings, servers, scripts, state } = await this.prepare(want, update);
      if (plan.version !== version) throw new AppError("conflict", "The settings of Claude Code or the scripts changed meanwhile. Nothing was done. Look at the change again.");
      // Our own files first: a hook must never point to nothing.
      if (state) {
        mkdirSync(this.home, { recursive: true });
        if (scripts) this.putScripts(scripts);
        writeFileSync(this.stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      }
      write(this.settingsPath, settings);
      write(this.serversPath, servers);
      if (state === null) rmSync(this.home, { recursive: true, force: true });
    } finally {
      free();
    }
  }

  private get stateFile(): string {
    return join(this.home, "state.json");
  }
  private state(): State | null {
    try {
      return JSON.parse(readFileSync(this.stateFile, "utf8")) as State;
    } catch {
      return null;
    }
  }
  private hasTool(): boolean {
    const servers = jsonAt(this.serversPath);
    return "value" in servers && ownServer(servers.value);
  }

  private async prepare(want: readonly string[], update: boolean) {
    const root = this.deps.root();
    const before = jsonAt(this.settingsPath);
    if ("bad" in before) throw new AppError("conflict", before.bad);
    const on = ownScripts(before.value.hooks);
    const hooks = want.filter((w) => w !== TOOL);
    const added = hooks.filter((w) => !on.includes(w));
    const now = root === null ? new Map<string, string>() : scriptsIn(join(root, "hooks"));
    const agreed = scriptsIn(join(this.home, "scripts"));
    const old = this.state();
    const taking = hooks.length > 0 && (update || added.length > 0);
    if ((taking || want.includes(TOOL)) && root === null) throw new AppError("conflict", "No skills repo is set, or its folder is gone. Choose one first.");
    if (added.length > 0) {
      const python = await this.pythonProblem();
      if (python) throw new AppError("conflict", python);
      const byHand = handScripts(before.value.hooks);
      if (added.some((a) => byHand.has(a))) throw new AppError("conflict", `It is in ${tilde(this.settingsPath)} already, put there by hand. Take it out there first, or it would run twice.`);
    }
    const offers = offersOf(taking ? now : agreed);
    if (hooks.length > 0 && offers === null) throw new AppError("conflict", `The skills repo has no file hooks/${EXAMPLE} that can be read, so it is not known when its hooks run.`);
    const unknown = hooks.find((h) => !(offers ?? []).some((o) => o.script === h) || !(taking ? now : agreed).has(h));
    if (unknown !== undefined) throw new AppError("conflict", "The skills repo doesn’t have one of these hooks any more. Reload the page and switch it off.");

    const made = new Set(old?.made ?? []);
    const settings = this.settingsWith(before.text, (offers ?? []).filter((o) => hooks.includes(o.script)), made, old?.madeFile === true);
    const serversBefore = jsonAt(this.serversPath);
    const mine = "value" in serversBefore && ownServer(serversBefore.value);
    let servers = { before: "text" in serversBefore ? serversBefore.text : null, after: "text" in serversBefore ? serversBefore.text : null };
    if (want.includes(TOOL) || mine) {
      if ("bad" in serversBefore) throw new AppError("conflict", serversBefore.bad);
      servers = this.serversWith(serversBefore, want.includes(TOOL), made);
    }
    const nothing = want.length === 0;
    const state: State | null = nothing ? null : { root: root ?? old!.root, agreedAt: hooks.length === 0 ? null : taking || !old?.agreedAt ? new Date().toISOString() : old.agreedAt, made: [...made].sort(), ...(before.text === null || old?.madeFile ? { madeFile: true } : {}) };
    const scripts = hooks.length === 0 ? new Map<string, string>() : taking ? now : null;
    const plan = {
      files: [
        { path: tilde(this.settingsPath), ...window(settings) },
        { path: tilde(this.serversPath), ...window(servers) },
      ].filter((f) => f.before !== f.after),
      scripts: taking ? differ(agreed, now).map((name) => ({ name, before: agreed.get(name) ?? null, after: now.get(name) ?? null })) : [],
    };
    const version = versionOf(...[settings.before, settings.after, servers.before, servers.after].map(String), JSON.stringify(plan.scripts), root ?? "");
    return { plan: { version, ...plan }, settings, servers, scripts, state };
  }

  /** The same file with these hooks of ours and no others. */
  private settingsWith(before: string | null, offers: readonly Offer[], made: Set<string>, madeFile: boolean) {
    let text = before ?? "{}\n";
    const hooks = () => (parse(text).hooks ?? {}) as Hooks;
    for (const event of Object.keys(hooks())) {
      const groups = hooks()[event];
      if (!Array.isArray(groups)) continue;
      const command = (o: Offer) => JSON.stringify(this.entry(o));
      // What is already there as it should be stays where it is.
      const keep = offers.filter((o) => o.event === event && groups.some((g) => JSON.stringify(g) === command(o)));
      for (let g = groups.length - 1; g >= 0; g -= 1) {
        const all = Array.isArray(groups[g]?.hooks) ? groups[g]!.hooks! : [];
        const own = all.map((h) => ownScript(h) !== null);
        if (!own.includes(true) || keep.some((o) => command(o) === JSON.stringify(groups[g]))) continue;
        if (own.every(Boolean)) text = remove(text, ["hooks", event, g]);
        else for (let h = own.length - 1; h >= 0; h -= 1) if (own[h]) text = remove(text, ["hooks", event, g, "hooks", h]);
      }
    }
    for (const o of offers) {
      if (hooks()[o.event]?.some((g) => JSON.stringify(g) === JSON.stringify(this.entry(o)))) continue;
      if (!has(text, ["hooks"])) (text = add(text, [], "hooks", {})), made.add("hooks");
      if (!has(text, ["hooks", o.event])) (text = add(text, ["hooks"], o.event, [])), made.add(`hooks.${o.event}`);
      text = add(text, ["hooks", o.event], null, this.entry(o));
    }
    // What we made for it goes when nobody else uses it.
    for (const [event, groups] of Object.entries(hooks())) if (made.has(`hooks.${event}`) && Array.isArray(groups) && groups.length === 0) (text = remove(text, ["hooks", event])), made.delete(`hooks.${event}`);
    if (made.has("hooks") && Object.keys(hooks()).length === 0) (text = remove(text, ["hooks"])), made.delete("hooks");
    if (!isDeepStrictEqual(withoutOurs(before), withoutOurs(text))) throw new AppError("internal", "The change would have touched more than its own lines, so nothing was done. Send this to whoever looks after Z7 Code.");
    const empty = Object.keys(parse(text)).length === 0;
    return { before, after: empty && (before === null || madeFile) ? null : text };
  }

  private serversWith(given: { text: string | null; value: Record<string, unknown> }, on: boolean, made: Set<string>) {
    const entry = { type: "stdio", command: nodeHere(this.env), args: [SERVER_FILE, this.stateFile] };
    const there = serverIn(given.value);
    if (there && !ownServer(given.value)) {
      if (on) throw new AppError("conflict", `Claude Code has another tool with the name ${SERVER} already. Remove that one first.`);
      return { before: given.text, after: given.text };
    }
    let text = given.text ?? "{}\n";
    if (there && !(on && isDeepStrictEqual(there, entry))) text = remove(text, ["mcpServers", SERVER]);
    if (on && !(there && isDeepStrictEqual(there, entry))) {
      if (!has(text, ["mcpServers"])) (text = add(text, [], "mcpServers", {})), made.add("mcpServers");
      text = add(text, ["mcpServers"], SERVER, entry);
    }
    if (!on && made.has("mcpServers") && Object.keys((parse(text).mcpServers ?? {}) as object).length === 0) (text = remove(text, ["mcpServers"])), made.delete("mcpServers");
    const rest = (t: string | null) => {
      const { mcpServers, ...others } = t === null ? {} : parse(t);
      const { [SERVER]: _, ...servers } = (mcpServers ?? {}) as Record<string, unknown>;
      return [others, servers];
    };
    if (!isDeepStrictEqual(rest(given.text), rest(text))) throw new AppError("internal", "The change would have touched more than its own lines, so nothing was done. Send this to whoever looks after Z7 Code.");
    return { before: given.text, after: text };
  }

  /** One entry of the settings. Without our file it does nothing: Python would end in a way that stops Claude. */
  private entry(o: Offer): Group {
    const run = quoted(join(this.home, RUN));
    return { ...(o.matcher === null ? {} : { matcher: o.matcher }), hooks: [{ type: "command", command: `test ! -f ${run} || ${PYTHON()} ${run} ${o.script}`, timeout: o.timeout }] };
  }

  private putScripts(scripts: ReadonlyMap<string, string>): void {
    const next = mkdtempSync(join(this.home, "next-"));
    for (const [name, text] of scripts) writeFileSync(join(next, name), text);
    rmSync(join(this.home, "scripts"), { recursive: true, force: true });
    renameSync(next, join(this.home, "scripts"));
    writeFileSync(join(this.home, RUN), readFileSync(join(import.meta.dirname, RUN), "utf8"));
  }

  private pythonProblem(): Promise<string | null> {
    this.python ??= (async () => {
      const missing = "Python 3 is not on this computer, and the hooks need it. Install it (python.org), then reload this page.";
      const at = onPath(PYTHON(), this.env);
      if (at === null) return missing;
      // Apple's stand-in opens a window that offers to install something.
      if (at === "/usr/bin/python3" && process.platform === "darwin" && (await exec("/usr/bin/xcode-select", ["-p"])).code !== 0) return missing;
      const { stdout, code } = await exec(at, ["-c", "import sys; print(sys.version_info >= (3, 9))"], { env: this.env, timeoutMs: 15_000 });
      return code !== 0 ? missing : stdout.trim() === "True" ? null : "The Python on this computer is too old. The hooks need version 3.9 or newer. Install a newer one, then reload this page.";
    })().then((problem) => {
      // Asked again until it is there.
      if (problem !== null) this.python = null;
      return problem;
    });
    return this.python;
  }
}

// ---------- the user's files ----------

const real = (path: string) => (existsSync(path) ? realpathSync(path) : path);
const parse = (text: string) => JSON.parse(text.replace(/^﻿/, "")) as Record<string, unknown>;

function jsonAt(path: string): { text: string | null; value: Record<string, unknown> } | { bad: string } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { text: null, value: {} };
    return { bad: `${tilde(path)} can’t be opened, so nothing is changed there. Check that you are allowed to read it.` };
  }
  const bad = { bad: `${tilde(path)} has a mistake in it, so nothing is changed there. Open it in your editor and correct it, then come back.` };
  try {
    if (Buffer.from(text).compare(readFileSync(path)) !== 0) return bad; // not UTF-8
    const value = parse(text) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return bad;
    const { hooks, mcpServers } = value as { hooks?: unknown; mcpServers?: unknown };
    const isMap = (v: unknown) => v === undefined || (typeof v === "object" && v !== null && !Array.isArray(v));
    if (!isMap(hooks) || !isMap(mcpServers) || Object.values(hooks ?? {}).some((g) => !Array.isArray(g))) return bad;
    return { text, value: value as Record<string, unknown> };
  } catch {
    return bad;
  }
}

/** Whole or not at all, with the old one kept beside it. */
function write(path: string, { before, after }: { before: string | null; after: string | null }): void {
  if (before === after) return;
  if ((existsSync(path) ? readFileSync(path, "utf8") : null) !== before) throw new AppError("conflict", `${tilde(path)} changed meanwhile. Nothing was done there. Look at the change again.`);
  try {
    const mode = before === null ? 0o600 : statSync(path).mode;
    if (before !== null) {
      const mark = `${basename(path)}.before-z7-code-`;
      const copies = () => readdirSync(dirname(path)).filter((f) => f.startsWith(mark)).sort();
      writeFileSync(join(dirname(path), `${mark}${new Date().toISOString().replaceAll(/[:.]/g, "-")}`), before, { mode });
      for (const old of copies().slice(0, -KEEP_COPIES)) rmSync(join(dirname(path), old), { force: true });
    }
    if (after === null) return rmSync(path);
    mkdirSync(dirname(path), { recursive: true });
    const next = `${path}.z7-code-${process.pid}`;
    writeFileSync(next, after, { mode });
    renameSync(next, path);
  } catch (err) {
    console.error(`${path} was not changed`, err);
    throw new AppError("internal", `${tilde(path)} could not be written. Check that you are allowed to change it and that the disk is not full.`);
  }
}

/** Claude Code holds this while it writes the same file. */
async function lock(path: string): Promise<() => void> {
  const at = `${path}.lock`;
  for (let i = 0; i < 40; i += 1) {
    try {
      mkdirSync(at);
      return () => rmdirSync(at);
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code === "ENOENT") return () => {}; // no such folder yet, so nobody else writes there
      if (code !== "EEXIST") throw err;
      const since = statSync(at, { throwIfNoEntry: false })?.mtimeMs;
      if (since !== undefined && Date.now() - since > 15_000) rmSync(at, { recursive: true, force: true });
      else await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new AppError("busy", "Claude Code is writing its settings right now. Try again in a moment.");
}

/** Only the lines from the first to the last change; what looks like a password is not shown. */
function window({ before, after }: { before: string | null; after: string | null }): { before: string | null; after: string | null } {
  if (before === after) return { before: null, after: null };
  if (before === null || after === null) return { before, after };
  const [a, b] = [before.split("\n"), after.split("\n")];
  let top = 0;
  while (top < Math.min(a.length, b.length) && a[top] === b[top]) top += 1;
  let end = 0;
  while (end < Math.min(a.length, b.length) - top && a.at(-1 - end) === b.at(-1 - end)) end += 1;
  const from = Math.max(0, top - 1);
  const cut = (lines: string[]) => lines.slice(from, lines.length - Math.max(0, end - 1)).map((l) => (secretLine(l) === null ? (l.length > 600 ? `${l.slice(0, 300)} … ${l.slice(-300)}` : l) : "(a line that looks like a password)")).join("\n");
  return { before: cut(a), after: cut(b) };
}

// ---------- which entries are ours ----------

const quoted = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
const SCRIPT = /^[\w-]+\.py$/;

function ownScript(h: HookCommand): string | null {
  return new RegExp(`/${OURS}/${RUN.replace(".", "\\.")}' ([\\w-]+\\.py)$`).exec(typeof h?.command === "string" ? h.command : "")?.[1] ?? null;
}
const commandsOf = (hooks: unknown): HookCommand[] => Object.values((hooks ?? {}) as Hooks).flatMap((groups) => (Array.isArray(groups) ? groups.flatMap((g) => (Array.isArray(g?.hooks) ? g.hooks : [])) : []));
const ownScripts = (hooks: unknown): string[] => [...new Set(commandsOf(hooks).flatMap((h) => ownScript(h) ?? []))];
/** The same scripts, from the folder of a skills repo. */
const handScripts = (hooks: unknown): Set<string> => new Set(commandsOf(hooks).filter((h) => ownScript(h) === null).flatMap((h) => /\/hooks\/([\w-]+\.py)\b/.exec([h.command, ...(Array.isArray(h.args) ? h.args : [])].join(" "))?.[1] ?? []).filter((s) => s in KNOWN));

function withoutOurs(text: string | null): unknown {
  if (text === null) return { hooks: {} };
  const value = parse(text);
  const left = Object.entries((value.hooks ?? {}) as Hooks).flatMap(([event, groups]) => {
    const others = groups.flatMap((g) => {
      const own = Array.isArray(g?.hooks) && g.hooks.some((h) => ownScript(h) !== null);
      const rest = own ? g.hooks!.filter((h) => ownScript(h) === null) : [];
      return !own ? [g] : rest.length === 0 ? [] : [{ ...g, hooks: rest }];
    });
    return others.length === 0 ? [] : [[event, others] as const];
  });
  return { ...value, hooks: Object.fromEntries(left) };
}

const serverIn = (value: Record<string, unknown>) => ((value.mcpServers ?? {}) as Record<string, { command?: unknown; args?: unknown } | undefined>)[SERVER];
function ownServer(value: Record<string, unknown>): boolean {
  const args = serverIn(value)?.args;
  return Array.isArray(args) && typeof args[1] === "string" && args[1].endsWith(`/${OURS}/state.json`);
}

// ---------- the scripts ----------

/** Its hooks and the example that says when they run; not the tests. */
function scriptsIn(folder: string): Map<string, string> {
  const found = new Map<string, string>();
  if (!isFolder(folder)) return found;
  for (const name of namesIn(folder, "files")) {
    if (name !== EXAMPLE && (!SCRIPT.test(name) || name.startsWith("test_"))) continue;
    try {
      const text = readText(join(folder, name));
      if (text !== null) found.set(name, text);
    } catch {
      // Too long or no text: then it is not offered.
    }
  }
  return found;
}
const differ = (before: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>) => [...new Set([...before.keys(), ...now.keys()])].filter((n) => before.get(n) !== now.get(n)).sort();

function offersOf(scripts: ReadonlyMap<string, string> | null): Offer[] | null {
  try {
    const { hooks } = JSON.parse(scripts?.get(EXAMPLE) ?? "") as { hooks: Hooks };
    return Object.entries(hooks).flatMap(([event, groups]) =>
      groups.flatMap((g) =>
        (g.hooks ?? []).flatMap((h): Offer[] => {
          const script = /([\w-]+\.py)\b/.exec([h.command, ...(h.args ?? [])].join(" "))?.[1];
          return script === undefined || !scripts!.has(script) || !/^\w+$/.test(event) ? [] : [{ event, matcher: typeof g.matcher === "string" ? g.matcher : null, script, timeout: typeof h.timeout === "number" ? h.timeout : 10 }];
        }),
      ),
    );
  } catch {
    return null;
  }
}

/** What a script says about itself. */
const firstLine = (text: string) => /^\s*"""(.+?)(?:"""|$)/m.exec(text)?.[1]?.trim() ?? "A hook of your skills repo.";

function onPath(name: string, env: NodeJS.ProcessEnv): string | null {
  // Windows: with its endings, and not the stand-in of the Microsoft Store that only offers to install Python.
  if (isWindows()) {
    const found = findProgram(name, env);
    return found === null || /[\\/]WindowsApps[\\/]/i.test(found) ? null : found;
  }
  return (env.PATH ?? "").split(delimiter).filter((d) => d.startsWith("/")).map((d) => join(d, name)).find((p) => statSync(p, { throwIfNoEntry: false })?.isFile()) ?? null;
}
/** Python 3 is called python on Windows. The hooks run in Git's bash there, as Claude Code runs them. */
export const PYTHON = (platform: NodeJS.Platform = process.platform): string => (platform === "win32" ? "python" : "python3");
/** A path that stays the same when Node.js is updated, when there is one. */
function nodeHere(env: NodeJS.ProcessEnv): string {
  const own = realpathSync(process.execPath);
  return (env.PATH ?? "").split(delimiter).filter((d) => d.startsWith("/")).map((d) => join(d, "node")).find((p) => existsSync(p) && realpathSync(p) === own) ?? process.execPath;
}
