import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { get, type IncomingMessage } from "node:http";
import { connect, createServer } from "node:net";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parseEnv } from "node:util";
import type { PreviewCommand, PreviewPart, PreviewProgram, PreviewSide, PreviewView, PythonChoice } from "../../../shared/work.ts";
import { idOf, idsOf, setOf } from "../../../shared/previewSet.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { Thread } from "../chats/types.ts";
import { git } from "../git/git.ts";
import { emptyInner } from "../git/inner.ts";
import type { Snapshots } from "../git/snapshots.ts";
import type { Closes } from "../guardrails/rules.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { exec } from "../lib/exec.ts";
import { isAppPort, locked, lockProblem } from "../lib/lock.ts";
import { hasProgram, isWindows, windowsShell } from "../lib/onWindows.ts";
import { heldOnWindows, listenersOf } from "../lib/netstat.ts";
import { listProcesses, withDescendants } from "../lib/processTree.ts";
import { Held, standIns } from "../programs/held.ts";
import { type Program, Programs } from "../programs/programs.ts";
import { bringNode, closedFor, halfOf, isCutOff, sameLock, setupFolders, type Packages } from "../workspace/packages.ts";
import { Pythons } from "../workspace/pythons.ts";
import { isInSameRepo } from "../workspace/setupFrom.ts";
import { bringSettings, settingFiles, settingsClosed } from "../workspace/settingFiles.ts";
import { cleanEnv } from "../workspace/terminals.ts";
import { findApps, type Found, listed, missingOf, type Part, partOf, type Plan, withoutText } from "./apps.ts";
import { installCommand, lockOf, portIn, repoAbove, usualPort, withPort, wordsOf } from "./command.ts";
import { type Need, type PythonEnv, pythonNeed, readSmall, upTo, withPython } from "./environment.ts";
import { fillEnv, leftOutText, readTask, type Task } from "./launch.ts";
import { type Proxy, startProxy } from "./proxy.ts";

const SHOWN_LINES = 60;
/** Longer than this and it is not coming. */
const START_MS = 5 * 60_000;
/** Nobody looks at it: it ends, and starts again when somebody does. */
const IDLE_MS = 10 * 60_000;
const POLL_MS = 250;
const WAS_MS = 400;
/** A page that somebody else started: how often it is looked whether it is still there. */
const THERE_MS = 5000;

type Which = "now" | "before";
/** One program of a side, while it runs and after. */
interface Running {
  id: string;
  part: Part;
  step: boolean;
  state: PreviewPart["state"];
  needs: Need | null;
  /** Above what the program writes: the line it was started with. */
  first: string[];
  program: Program | null;
  proxy: Proxy | null;
  /** Where it answers, once it does. */
  at: { host: string; port: number } | null;
  /** Where others look for it. */
  known: number | null;
  address: string | null;
  problem: string | null;
  held: Held;
  /** The user stopped this one. */
  over: AbortController;
}
interface Side {
  key: string;
  which: Which;
  /** Where the files are. */
  root: string;
  /** Where packages and settings files come from when they are not in `root`. */
  from: string | null;
  /** The user's own folder, when the chat works in a copy. */
  own: string | null;
  /** Where the rest of its setup comes from (`setupFolders`). */
  also: string[];
  state: PreviewSide["state"];
  command: PreviewCommand;
  plan: Plan | null;
  parts: Running[];
  /** Ports that programs of it have or wait for. */
  taken: Set<number>;
  /** What is installed right now, and what was before. */
  installing: Program | null;
  lines: string[];
  notes: string[];
  needs: Need | null;
  /** The user pressed the button that says what is installed. */
  mayInstall: boolean;
  problem: string | null;
  address: string | null;
  startedAt: string;
  seen: number;
  /** True = the user clicked Start. It runs until the user clicks Stop; no auto-end after a quiet stretch. */
  byUser: boolean;
  /** What it was made from; only for "before". */
  sha: string | null;
  /** Of a page without a program. */
  proxy: Proxy | null;
  /** Looks whether something was held back. */
  watch: NodeJS.Timeout | undefined;
  /** When its output was last told to the page. */
  told: number;
  over: AbortController;
  done: Promise<void>;
  /** What its program may not change: the packages of the user's own folder. */
  closes: Closes[];
}

type Was = { sha: string; is: "answer" | "branch" } | null;
interface Looked {
  was: Was;
  /** What the page was last told. */
  given: Was;
  on: Promise<void> | null;
  /** Asked again while it looked. */
  again: boolean;
  /** Not looked again before this. */
  rest: number;
}

export interface PreviewsDeps {
  db: DatabaseSync;
  store: ChatStore;
  snapshots: Snapshots;
  changes: Changes;
  dataDir: string;
  packages?: Pick<Packages, "ready" | "kept" | "bringSettings" | "bringAll" | "before"> | undefined;
  programs?: Programs;
  pythons?: Pythons;
  /** Brings the code of repos inside the repo into a copy that was made without. What it says is for the user. */
  fill?: (threadId: string) => Promise<string[]>;
}

/** Something is missing that can be installed. */
class Missing extends AppError {
  readonly need: Need;
  constructor(need: Need) {
    super("conflict", need.text);
    this.need = need;
  }
}

/** The page of a repo, as the chat's files are now and as they were: its own programs are started, shown, and always ended again. */
export class Previews {
  private readonly deps: PreviewsDeps;
  private readonly programs: Programs;
  private readonly pythons: Pythons;
  private readonly all = new Map<string, Side>();
  /** Folders whose page the user stopped. */
  private readonly stopped = new Set<string>();
  /** Copies whose inner repos were looked after since the app started. */
  private readonly filled = new Map<string, Promise<string[]>>();
  /** What was there before, as last looked up. In a big repo that takes seconds, and the page does not wait for it. */
  private readonly befores = new Map<string, Looked>();
  private readonly timer: NodeJS.Timeout;

  constructor(deps: PreviewsDeps) {
    this.deps = deps;
    this.programs = deps.programs ?? new Programs(deps.db);
    this.pythons = deps.pythons ?? new Pythons(deps.dataDir);
    this.timer = setInterval(() => {
      // One the user pressed Start for runs until they press Stop. One with a step before it reaches further than its page, like a tunnel: same rule. The rest ends when nobody has looked for a while.
      for (const s of this.all.values()) if (s.state !== "failed" && !s.byUser && !s.plan?.step && Date.now() - s.seen > IDLE_MS) void this.end(s);
    }, 10_000);
    this.timer.unref();
  }

  /** Call once at start-up: what still runs since the app was cut off ends. */
  recover(tries = 5): void {
    this.programs.recover(tries);
    void rm(this.beforeFolder, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }

  async get(threadId: string): Promise<PreviewView> {
    const thread = this.thread(threadId);
    const folder = folderOf(thread);
    const off = { command: this.commandOf(thread.projectId), offers: [], aside: [], asks: null, pythons: [], step: null, auto: false, hasPage: true, files: [], setup: null, now: view(undefined), before: view(undefined), beforeIs: null, stopped: false };
    if (folder.state !== "ready") return { ...off, folder: folder.state };
    const { path } = folder;
    const now = this.all.get(keyOf(path, "now"));
    const before = this.all.get(keyOf(path, "before"));
    for (const s of [now, before]) if (s) s.seen = Date.now();
    const own = this.ownFolder(thread, path);
    const owns = this.setupOf(thread, path);
    const aside = own === null ? [] : await this.fill(threadId, path);
    const [found, inner] = await Promise.all([this.find(thread, path), own === null ? [] : emptyInner(path)]);
    const saved = off.command;
    const picked = saved === null || isElsewhere(saved) ? null : planOf(path, saved, found);
    // Said once for the repo, but not in the files of this chat: another way is offered in its place.
    const gone = saved === null || isElsewhere(saved) ? null : picked === null ? `“${saved.entry === "all" ? "All apps" : idsOf(saved.entry) ? "What was picked together" : saved.entry?.split("#").slice(1).join("#")}”, which was started here before, is not in the launch file any more.` : (missing(path, picked, saved, inner) ?? null);
    const command = gone === null ? saved : null;
    if (gone !== null && !now) aside.push(`${gone} Pick how to start it below.`);
    for (const f of inner) if (gone === null || !gone.includes(` ${f} `)) aside.push(`The code of ${f} is not in this chat's copy: it is a repo of its own that could not be brought along.`);
    const left = leftOutText(found.leftOut);
    if (left) aside.push(left);
    const was = await this.wasSoon(thread, path);
    // It shows what was there before the newest change, also when that changed.
    if (before && before.sha !== null && was && was.sha !== before.sha && (before.state === "ready" || before.state === "starting")) {
      before.sha = was.sha;
      await this.deps.snapshots.putAt(path, was.sha, before.root).catch((err: unknown) => console.error("the files from before could not be renewed", err));
    }
    const plans = found.plans.filter((p) => missing(path, p, p.command, inner) === null).slice(0, 24);
    const best = command === null ? (plans[0] ?? null) : picked;
    return {
      folder: "ready",
      command,
      offers: plans.map((p) => ({ id: p.id, kind: p.kind, name: p.name, command: p.command, programs: p.parts.map((x) => this.programView(path, owns, x)), page: p.command.entry === undefined || p.parts.length === 0 || p.parts.some((x) => x.page), step: p.step, without: withoutText(p.without) })),
      aside,
      asks: best && this.asks(path, best),
      pythons: this.saidPythons(path, best),
      step: best?.step ?? null,
      auto: command !== null && !picked?.step && (picked === null || command.entry === undefined || picked.parts.some((p) => p.page)) && !(best && this.asks(path, best)),
      hasPage: found.hasPage,
      files: [...new Set((await Promise.all(owns.map(settingFiles))).flat())].filter((f) => !existsSync(join(path, f))),
      setup: own === null ? null : { projectId: thread.projectId, own, from: owns[1] ?? null },
      now: view(now),
      before: view(before),
      // Several programs with ports of their own can't run twice, and a repo inside the repo has a past of its own.
      beforeIs: command !== null && (isElsewhere(command) || (picked?.parts.length ?? 0) > 1 || picked?.parts.some((p) => repoAbove(path, p.cwd) !== path)) ? null : (was?.is ?? null),
      stopped: this.stopped.has(path),
    };
  }

  /** Something to show here? The repo's own folder answers while the chat has none yet. */
  async has(threadId: string): Promise<boolean> {
    const thread = this.thread(threadId);
    if (thread.projectId === WITHOUT_REPO) return false;
    // Nothing starts before it is said, so this is also true for one that runs.
    if (this.commandOf(thread.projectId) !== null) return true;
    const folder = folderOf(thread);
    const path = folder.state === "ready" ? folder.path : this.deps.store.getProject(thread.projectId)?.rootPath;
    return path !== undefined && isFolder(path) && (await this.find(thread, path)).hasPage;
  }

  async say(threadId: string, given: PreviewCommand): Promise<void> {
    const thread = this.thread(threadId);
    const command = given.command.trim();
    const words = wordsOf(command);
    if (words.length === 0 && command !== "") throw new AppError("bad_request", "Write the command that starts the page.");
    const folder = given.folder.trim().replace(/^(\.\/)+|\/+$/g, "");
    if (folder.startsWith("/") || folder.split("/").includes("..")) throw new AppError("bad_request", "The folder is named from the top folder of the repo, like apps/web.");
    const { port, entry } = given;
    if (port !== null && !(Number.isInteger(port) && port > 0 && port < 65536)) throw new AppError("bad_request", "The port is a number from 1 to 65535, like 3000.");
    // In there it would have the rights of our own page.
    if (port !== null && isAppPort(port)) throw new AppError("bad_request", `Port ${port} belongs to Z7 Code itself. Write the port of the repo's page, or leave it empty.`);
    const at = folderOf(thread);
    if (at.state === "ready" && !isFolder(join(at.path, folder))) throw new AppError("bad_request", `There is no folder ${folder} in this repo.`);
    if (entry !== undefined && at.state === "ready" && planOf(at.path, given, await this.find(thread, at.path)) === null) throw new AppError("bad_request", "This is not in the launch file any more. Pick another way to start.");
    this.keep(thread.projectId, { ...given, command, folder });
    if (at.state === "ready") await this.closeIn(at.path);
    this.deps.changes.tell("preview");
  }

  private keep(projectId: string, { command, folder, port, withFiles, entry }: PreviewCommand): void {
    this.deps.db.prepare("INSERT INTO previews (project_id, command, folder, port, with_files, entry) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (project_id) DO UPDATE SET command = excluded.command, folder = excluded.folder, port = excluded.port, with_files = excluded.with_files, entry = excluded.entry").run(projectId, command, folder, port, withFiles ? 1 : 0, entry ?? null);
  }

  /** Which Python a folder of the repo uses, for everything the app runs there. */
  sayPython(threadId: string, folder: string, choice: string | null): void {
    const at = folderOf(this.thread(threadId));
    if (at.state !== "ready") throw new AppError("conflict", "There are no files yet. They come with the first message.");
    if (folder.startsWith("/") || folder.split("/").includes("..")) throw new AppError("bad_request", "The folder is named from the top folder of the repo, like apps/web.");
    this.pythons.say(at.path, folder, choice);
    this.deps.changes.tell("preview");
  }

  /** Twice is once. One that failed starts again. `install` = the user pressed the button that says what is installed. */
  async start(threadId: string, which: Which, install = false): Promise<void> {
    const thread = this.thread(threadId);
    if (thread.archivedAt !== null) throw new AppError("conflict", "This chat is in the archive. Bring it back to see its page.");
    const folder = folderOf(thread);
    if (folder.state === "none") throw new AppError("conflict", "There are no files yet. They come with the first message.");
    if (folder.state === "missing") throw new AppError("conflict", "The files of this chat are gone. Start a new chat to go on.");
    const { path } = folder;
    const command = this.commandOf(thread.projectId);
    if (!command) throw new AppError("conflict", "Say first how the page of this repo is started.");
    const own = this.ownFolder(thread, path);
    const withProgram = command.command !== "" || command.entry !== undefined;
    const problem = withProgram ? lockProblem("The page") : null;
    if (problem !== null) throw new AppError("conflict", problem);
    if (which === "before" && isElsewhere(command)) throw new AppError("conflict", "This page is started outside of the app, so there is none from before.");
    let plan: Plan | null = null;
    if (withProgram) {
      if (own !== null) await this.fill(threadId, path);
      if (own !== null) await this.deps.packages?.bringAll(this.setupOf(thread, path), path, false, which === "now" && command.withFiles).catch((err: unknown) => console.error("the setup could not be brought", err));
      plan = planOf(path, command, await this.find(thread, path));
      if (!plan) throw new AppError("conflict", "What was started here before is not in the launch file any more. Pick another way to start.");
      const gone = missing(path, plan, command, own === null ? [] : await emptyInner(path));
      if (gone !== null) throw new AppError("conflict", `${gone} Pick another way to start.`);
      const asks = this.asks(path, plan);
      if (asks) throw new AppError("conflict", `Pick first which Python ${asks.folder === "" ? "the top folder" : asks.folder} uses: there are several here.`);
      if (which === "before" && plan.parts.length > 1) throw new AppError("conflict", "Several programs run here, and they can't run twice, so there is no page from before.");
    }
    this.stopped.delete(path);
    const key = keyOf(path, which);
    const known = this.all.get(key);
    if (known && known.state !== "failed") return;
    if (known) await this.end(known);
    // With one port for both only one of them can run.
    const second = command.port === null ? undefined : this.all.get(keyOf(path, which === "now" ? "before" : "now"));
    if (second) await this.end(second);
    const was = which === "before" ? await this.was(thread, path) : null;
    if (which === "before" && !was) throw new AppError("conflict", "Nothing is different yet, so there is no page from before.");
    // Asked twice at the same moment.
    if (this.all.get(key)) return;
    const root = which === "now" ? path : join(this.beforeFolder, createHash("sha256").update(path).digest("hex").slice(0, 24));
    const from = which === "now" ? own : path;
    const side: Side = { key, which, root, from, own, also: which === "now" ? this.setupOf(thread, path).slice(1) : [], watch: undefined, told: 0, state: "copying", command, plan: plan && (root === path ? plan : moved(plan, path, root)), parts: [], taken: new Set(), installing: null, lines: [], notes: [], needs: null, mayInstall: install, problem: null, address: null, startedAt: new Date().toISOString(), seen: Date.now(), byUser: true, sha: was?.sha ?? null, proxy: null, over: new AbortController(), done: Promise.resolve(), closes: [] };
    this.all.set(key, side);
    this.deps.changes.tell("preview");
    side.done = this.run(side, path).catch((err: unknown) => {
      if (side.over.signal.aborted) return;
      if (!(err instanceof AppError)) console.error("the preview failed", err);
      if (err instanceof Missing) side.needs = err.need;
      this.fail(side, err instanceof AppError ? err.message : "The page could not be started. Try again.");
    });
  }

  /** How the user runs one of the programs in a terminal: the folder, the settings and the command it is started with here. Null = the page that is shown first. */
  async byHand(threadId: string, id: string | null): Promise<{ cwd: string; env: Record<string, string>; text: string }> {
    const thread = this.thread(threadId);
    const folder = folderOf(thread);
    if (folder.state !== "ready") throw new AppError("conflict", "The files of this chat are not here. They come with the first message.");
    const s = this.all.get(keyOf(folder.path, "now"));
    const command = s?.command ?? this.commandOf(thread.projectId);
    const parts = s?.parts.filter((r) => !r.step).map((r) => r.part) ?? [];
    const known = id === null ? undefined : s?.parts.find((r) => r.id === id && !r.step)?.part;
    if (id !== null && id !== "step" && !known) throw new AppError("conflict", "This does not run any more. Start the preview again.");
    const own = this.ownFolder(thread, folder.path);
    const all = parts.length > 0 || command === null ? parts : (planOf(folder.path, command, await this.find(thread, folder.path))?.parts ?? []);
    const part = known ?? all.find((p) => p.page) ?? all[0];
    const steps = (s?.plan ?? (command && planOf(folder.path, command, await this.find(thread, folder.path))))?.stepIn;
    const last = (part && id !== "step") || !steps ? undefined : tasksOf(steps)?.at(-1);
    if (last) return { cwd: last.cwd, env: last.env, text: (last.words[1] === "-c" ? last.words[2]! : last.words.map(inShell).join(" ")).replace(/[\r\n]+/g, " ") };
    if (!part || command === null) return { cwd: folder.path, env: {}, text: "" };
    if (!isFolder(part.cwd)) throw new AppError("conflict", `The folder ${part.folder} is not there any more. Press “Change how it starts” and pick another way.`);
    const port = String(part.port ?? (await freePort()));
    const words = part.python === null ? part.words : part.words.map((w, i) => (i === 0 ? part.python! : w));
    const text = (command.entry === undefined ? command.command : words.map(inShell).join(" ")).replaceAll("{port}", port);
    const file = this.fileEnv({ root: folder.path, from: own, also: this.setupOf(thread, folder.path).slice(1) }, part) ?? {};
    const env = { ...file };
    for (const [k, v] of Object.entries(part.env)) env[k] = fillEnv(v, { ...cleanEnv(), ...env });
    return { cwd: part.cwd, env, text: text.replace(/[\r\n]+/g, " ") };
  }

  /** The step the launch file wants before the start once more, like after one that failed. */
  async step(threadId: string): Promise<void> {
    const folder = folderOf(this.thread(threadId));
    const s = folder.state === "none" ? undefined : this.all.get(keyOf(folder.path, "now"));
    if (!s || s.state === "failed" || !s.plan?.step) throw new AppError("conflict", "Start the programs first, then run this step.");
    if (s.parts.some((r) => r.id === "step" && r.state === "running")) return;
    const old = s.parts.filter((r) => r.step);
    s.parts = s.parts.filter((r) => !r.step);
    await Promise.all(old.map((r) => this.stopPart(r)));
    if (!s.over.signal.aborted) void this.runStep(s);
  }

  /** As an editor does before it starts the programs. It is over when the step has ended; what it leaves running stays, and its pages are shown too. */
  private async runStep(s: Side): Promise<void> {
    const { step, stepIn } = s.plan!;
    const r = running({ name: step!, folder: "", cwd: s.root, words: [], kind: "other", python: null, env: {}, envFile: null, page: false, score: -1, port: null }, "step");
    r.state = "running";
    s.parts.push(r);
    this.deps.changes.tell("preview");
    const failed = (words: string) => {
      [r.state, r.problem] = ["failed", words];
      this.deps.changes.tell("preview");
    };
    const tasks = stepIn && tasksOf(stepIn);
    if (!tasks) return failed("This step can't be run here. Run it in your editor, or in a terminal of this chat.");
    const signal = AbortSignal.any([s.over.signal, r.over.signal]);
    const mine: Program[] = [];
    for (const t of tasks) {
      r.first = [...r.first, ...(r.program?.lines ?? []), `$ ${t.words.at(-1)!.replaceAll(s.root, ".")}`];
      const { env } = this.envFor(s, { ...r.part, cwd: t.cwd, env: t.env }, r.held);
      // The user's own script knows which Python it wants.
      env.PATH = env.PATH!.split(delimiter).filter((p) => p !== this.pythons.look(s.root)).join(delimiter);
      const watch = setInterval(() => this.programs.look(), 1000);
      // What it leaves running is what it is for; it ends with the rest.
      const ended = this.spawn(s, t.words, t.cwd, env, { name: t.name, held: r.held, keep: true, started: (p) => (r.program = p, mine.push(p)) }).finally(() => clearInterval(watch));
      const code = await Promise.race([ended, this.goesOn(t, () => r.program, signal)]);
      if (signal.aborted) return;
      if (code === "goes on") continue;
      if (code !== 0) return failed(code === null ? "This step could not be started." : "This step ended with an error, so what it starts may be missing. What it wrote stands below.");
    }
    r.state = "ended";
    this.deps.changes.tell("preview");
    void this.followStep(s, mine, signal).catch((err: unknown) => console.error("what a step left running could not be looked at", err));
  }

  /** A step that is there but does not end: a watcher, or a server nobody marked as one. */
  private async goesOn(t: Task, program: () => Program | null, signal: AbortSignal): Promise<"goes on"> {
    const started = Date.now();
    const ready = t.background?.ready ? patternOf(t.background.ready) : null;
    let [written, quietSince] = [0, started];
    while (!signal.aborted) {
      await new Promise((done) => setTimeout(done, 300).unref());
      const p = program();
      if (p?.state !== "running") continue;
      if (p.written !== written) [written, quietSince] = [p.written, Date.now()];
      const quiet = Date.now() - quietSince;
      if (t.background !== null && (ready ? p.lines.some((l) => ready.test(l)) || Date.now() - started > 60_000 : (written > 0 && quiet > 2000) || Date.now() - started > 20_000)) return "goes on";
      if (t.background === null && quiet > 45_000 && (await listening(this.programs.pidsOf(p))).length > 0) return "goes on";
    }
    return new Promise(() => {});
  }

  /** The pages of what a step left running, as they come and go. */
  private async followStep(s: Side, mine: readonly Program[], signal: AbortSignal): Promise<void> {
    const seen = new Set<number>();
    for (let round = 0; !signal.aborted; round++) {
      for (const r of s.parts.filter((x) => x.step && x.at !== null && x.state === "ready")) {
        if (await isOpen(r.at!.port, r.at!.host)) continue;
        await r.proxy?.close();
        Object.assign(r, { state: "ended", proxy: null, at: null, address: null } satisfies Partial<Running>);
        seen.delete(r.part.port!);
        this.deps.changes.tell("preview");
      }
      for (const { port, cwd, name } of await listening(mine.flatMap((p) => this.programs.pidsOf(p)))) {
        if (seen.has(port) || signal.aborted) continue;
        const at = await look(port, signal);
        if (!at) continue;
        seen.add(port);
        if (!at.page) continue;
        // The system tells the real place, also of a folder that is only linked.
        const top = realpathSync(s.root);
        const folder = cwd.startsWith(`${top}${sep}`) ? relative(top, cwd) : "";
        const app = folder !== "" && existsSync(join(cwd, "package.json"));
        const r = running({ name: folder === "" ? name : folder.split("/").at(-1)!, folder, cwd, words: [], kind: "other", python: null, env: {}, envFile: null, page: true, score: -1, port }, `step:${port}`);
        const proxy = await startProxy(portsFor(`${s.key}:step:${port}`));
        if (signal.aborted) return void (await proxy.close());
        Object.assign(r, { step: true, state: "ready", proxy, at, address: `localhost:${port}`, first: [`Started by “${s.plan!.step}”.`] } satisfies Partial<Running>);
        this.join(s, r);
        s.parts = s.parts.filter((o) => o.id !== r.id);
        // The app's own page is the one to look at first.
        if (app) s.parts.unshift(r);
        else s.parts.push(r);
        this.deps.changes.tell("preview");
      }
      await new Promise((done) => setTimeout(done, round < 60 ? 1500 : 10_000).unref());
    }
  }

  /** Its address leads to it, and to the others at the ports they are known by. */
  private join(s: Side, r: Running): void {
    r.proxy!.to({ host: r.at!.host, port: r.at!.port, usual: r.known, others: () => new Map(s.parts.filter((o) => o !== r && o.at !== null).flatMap((o) => [...new Set([o.known ?? o.at!.port, o.at!.port])].map((p) => [p, o.at!] as const))) });
  }

  /** One more beside what runs. From now on they start together. */
  async add(threadId: string, id: string): Promise<void> {
    const thread = this.thread(threadId);
    const folder = folderOf(thread);
    const saved = this.commandOf(thread.projectId);
    if (folder.state !== "ready" || saved === null) throw new AppError("conflict", "Start the preview first, then add another one.");
    if (saved.command === "" && saved.entry === undefined) throw new AppError("conflict", "Nothing can run beside this page: it is only shown. Pick what to start under “Change how it starts”.");
    const { path } = folder;
    const own = this.ownFolder(thread, path);
    const found = await this.find(thread, path);
    const one = planOf(path, { ...saved, command: "", folder: "", port: null, entry: id }, found);
    if (!one || one.parts.length === 0) throw new AppError("conflict", "This is not in the repo any more. Pick another one.");
    const gone = missing(path, one, one.command, own === null ? [] : await emptyInner(path));
    if (gone !== null) throw new AppError("conflict", gone);
    const asks = this.asks(path, one);
    if (asks) throw new AppError("conflict", `Several Pythons are in ${asks.folder === "" ? "the top folder" : asks.folder}. Pick this one under “Change how it starts”, where you can say which.`);
    const command: PreviewCommand = { command: "", folder: "", port: null, withFiles: saved.withFiles, entry: setOf([idOf(saved), id]) };
    const plan = planOf(path, command, found)!;
    this.keep(thread.projectId, command);
    const before = this.all.get(keyOf(path, "before"));
    if (before) await this.end(before);
    const s = this.all.get(keyOf(path, "now"));
    if (!s || s.state !== "starting" || s.parts.length === 0) {
      // It has not come that far, or it failed: all of them from the start.
      if (s) await this.end(s);
      return this.start(threadId, "now");
    }
    [s.command, s.plan] = [command, plan];
    const fresh = plan.parts.filter((p) => !s.parts.some((r) => isSame(r.part, p)));
    const added = fresh.map((p, i) => running(p, String(s.parts.length + i)));
    s.parts.push(...added);
    for (const r of added) void this.startPart(s, r, path);
    this.deps.changes.tell("preview");
  }

  /** One of several, by itself. */
  async part(threadId: string, id: string, what: "stop" | "start", install = false): Promise<void> {
    const folder = folderOf(this.thread(threadId));
    const s = folder.state === "none" ? undefined : this.all.get(keyOf(folder.path, "now"));
    const r = s?.parts.find((x) => x.id === id && !x.step);
    if (!s || !r || folder.state === "none") throw new AppError("conflict", "This does not run any more. Start the preview again.");
    const off = r.state === "ended" || r.state === "failed";
    if (what === "stop") {
      if (off) return;
      if (s.parts.every((x) => x === r || x.state === "ended" || x.state === "failed")) return this.stop(threadId);
      await this.stopPart(r);
      return this.deps.changes.tell("preview");
    }
    if (!off) return;
    if (s.state === "failed") return this.start(threadId, "now", install);
    s.mayInstall = install;
    void this.startPart(s, r, folder.path);
  }

  private async stopPart(r: Running): Promise<void> {
    r.over.abort();
    [r.state, r.problem, r.at, r.address] = ["ended", null, null, null];
    const { proxy, program } = r;
    r.proxy = null;
    r.held.end();
    await Promise.all([proxy?.close(), program && this.programs.stop(program)]);
  }

  /** Its packages and settings, then the program: for one that comes later than the others. */
  private async startPart(s: Side, r: Running, chatFolder: string): Promise<void> {
    if (r.proxy) await r.proxy.close();
    Object.assign(r, { state: "starting", problem: null, needs: null, first: [], program: null, proxy: null, at: null, address: null, held: new Held(), over: new AbortController() } satisfies Partial<Running>);
    const signal = AbortSignal.any([s.over.signal, r.over.signal]);
    this.deps.changes.tell("preview");
    try {
      if (s.from !== null) await this.bring(s, s.from, [r.part]);
      const python = r.part.kind === "python" ? this.pythonOf(chatFolder, r.part) : null;
      const need = this.needOf(s.root, [], r.part);
      if (need) {
        if (need.steps.length === 0 || !this.canInstall(s, need)) throw new Missing(need);
        r.first.push(`$ ${need.command}`);
        await this.install(s, need, true);
      }
      s.needs = null;
      if (signal.aborted) return;
      if (r.part.page) {
        const proxy = await startProxy(portsFor(r === s.parts.find((x) => x.part.page) ? s.key : `${s.key}:${r.part.name}`));
        if (signal.aborted) return await proxy.close();
        r.proxy = proxy;
      }
      if (r.part.port !== null) s.taken.delete(r.part.port);
      await this.runPart(s, r, python && "env" in python ? python.env : null);
    } catch (err) {
      if (!signal.aborted) this.failPart(s, r, err);
    }
  }

  private failPart(s: Side, r: Running, err: unknown): void {
    if (!(err instanceof AppError)) console.error("a program of the preview failed", err);
    if (err instanceof Missing) [s.needs, r.needs] = [s.needs ?? err.need, err.need];
    [r.state, r.problem] = ["failed", err instanceof AppError ? err.message : `${r.part.name} could not be started. Try again.`];
    void this.programs.stop(r.program ?? NEVER);
    this.deps.changes.tell("preview");
  }

  /** Into the user's own folder, or a new environment: only after their click. */
  private canInstall(s: Side, need: Need): boolean {
    return s.mayInstall || (s.from !== null && /^(npm|pnpm|yarn|bun)$/.test(need.steps[0]![0]!));
  }

  async stop(threadId: string): Promise<void> {
    const folder = folderOf(this.thread(threadId));
    if (folder.state === "none") return;
    this.stopped.add(folder.path);
    await this.closeIn(folder.path);
  }

  seen(threadId: string): void {
    const { worktreePath } = this.thread(threadId);
    for (const s of this.all.values()) if (worktreePath !== null && (s.key === keyOf(worktreePath, "now") || s.key === keyOf(worktreePath, "before"))) s.seen = Date.now();
  }

  /** The address of the page, for a look at it: started if the user said how. `app` = which one, when several have a page. */
  async address(threadId: string, signal?: AbortSignal, app?: string): Promise<{ port: number; also?: string } | { problem: string }> {
    const v = await this.get(threadId);
    if (v.now.state === "off" && v.command !== null && v.step !== null) return { problem: `The user has to start this in the Preview tab: it also runs “${v.step}”, which can reach out of this computer. Ask them to press Start there.` };
    if (v.now.state === "off" && !v.auto) return { problem: v.asks ? "The user has to pick first which Python is used. Ask them to do that in the Preview tab." : (v.aside[0] ?? "What is started here has no page.") };
    await this.start(threadId, "now");
    const key = keyOf(this.thread(threadId).worktreePath!, "now");
    for (;;) {
      const s = this.all.get(key);
      if (!s || signal?.aborted) return { problem: "It was stopped." };
      s.seen = Date.now();
      const v = view(s);
      if (v.state === "failed") return { problem: [v.problem ?? "", ...v.lines.slice(-20)].join("\n") };
      const wanted = app === undefined ? undefined : v.parts.find((p) => p.page && (p.name.toLowerCase() === app.toLowerCase() || p.folder.toLowerCase() === app.toLowerCase()));
      if (app !== undefined && !wanted && v.parts.length > 0) return { problem: `There is no page called ${app}. These have one: ${v.parts.filter((p) => p.page).map((p) => p.name).join(", ")}.` };
      const it = wanted ?? v;
      if (it.state === "failed") return { problem: [it.problem ?? "", ...it.lines.slice(-20)].join("\n") };
      if (it.state === "ready" && it.port === null) return { problem: "What runs here has no page." };
      if (it.state === "ready") return { port: it.port!, ...(v.parts.length > 1 ? { also: v.parts.map((p) => `${p.name}: ${p.state === "failed" ? `failed. ${p.problem ?? ""}` : p.state === "ready" || p.state === "running" ? "runs" : p.state}`).join("\n") } : {}) };
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }

  /** The chat goes away or into the archive. Another chat may still use the folder. */
  async closeOf(chat: Pick<Thread, "id" | "projectId" | "worktreePath"> | null): Promise<void> {
    if (!chat?.worktreePath) return;
    const { worktreePath } = chat;
    if (this.deps.store.listThreads({ projectId: chat.projectId }).some((t) => t.id !== chat.id && t.archivedAt === null && t.worktreePath === worktreePath)) return;
    await this.closeIn(worktreePath);
  }

  /** Does the page of this folder run, or the one from before? */
  isIn(folder: string): boolean {
    return (["now", "before"] as const).some((w) => (this.all.get(keyOf(folder, w))?.state ?? "failed") !== "failed");
  }

  async closeIn(folder: string): Promise<void> {
    await Promise.all((["now", "before"] as const).map((w) => this.all.get(keyOf(folder, w))).map((s) => s && this.end(s)));
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await Promise.all([...this.all.values()].map((s) => this.end(s)));
    if (!this.deps.programs) await this.programs.close();
  }

  // ---------- what there is to start ----------

  private async find(thread: Thread, path: string): Promise<Found> {
    return findApps({ root: path, owns: this.setupOf(thread, path), listed: await filesIn(path) });
  }

  /** Made by the app: what is half done in it may be made anew. */
  private isCopy(root: string): boolean {
    return this.deps.db.prepare("SELECT 1 FROM copies WHERE path = ?").get(root) !== undefined;
  }

  /** Once per copy, and again when it was not there. */
  private async fill(threadId: string, path: string): Promise<string[]> {
    const { fill } = this.deps;
    if (!fill || (this.filled.has(path) && (await emptyInner(path)).length === 0)) return [];
    let on = this.filled.get(path);
    if (!on) {
      on = fill(threadId).catch((err: unknown) => (console.error("the inner repos could not be brought", err), []));
      this.filled.set(path, on);
    }
    return [...(await on)];
  }

  /** Where its Python is looked for: the folder of its file, else where it runs. */
  private placeOf(root: string, p: Part): string {
    const file = p.words.find((w) => /\.py$/.test(w));
    const at = file === undefined ? p.cwd : dirname(isAbsolute(file) ? file : join(p.cwd, file));
    return at === root || at.startsWith(`${root}${sep}`) ? at : p.cwd;
  }

  private pythonOf(root: string, p: Part): { env: PythonEnv | null; said: boolean } | { ask: PythonChoice[]; folder: string } {
    if (p.python !== null && existsSync(p.python)) {
      const home = dirname(dirname(p.python));
      if (existsSync(join(home, "pyvenv.cfg")) || existsSync(join(home, "conda-meta"))) return { env: { home, name: relative(root, home).startsWith("..") ? home : relative(root, home), broken: false }, said: true };
      return { env: null, said: true };
    }
    const place = this.placeOf(root, p);
    const picked = this.pythons.pick(root, place);
    return "ask" in picked ? { ...picked, folder: relative(root, place) } : picked;
  }

  private asks(root: string, plan: Plan): PreviewView["asks"] {
    for (const p of plan.parts) {
      if (p.kind !== "python") continue;
      const picked = this.pythonOf(root, p);
      if ("ask" in picked) return { folder: picked.folder, choices: picked.ask };
    }
    return null;
  }

  private saidPythons(root: string, plan: Plan | null): PreviewView["pythons"] {
    const folders = new Set(plan?.parts.filter((p) => p.kind === "python").flatMap((p) => [...upTo(root, this.placeOf(root, p))].map((at) => relative(root, at))) ?? []);
    return [...folders].flatMap((folder) => {
      const picked = this.pythons.saidFor(root, folder);
      return picked === null ? [] : [{ folder, picked, choices: this.pythons.choices(root) }];
    });
  }

  private programView(root: string, owns: readonly string[], p: Part): PreviewProgram {
    const need = this.needOf(root, owns, p);
    const python = p.kind === "python" ? this.pythonOf(root, p) : null;
    const node = existsSync(join(p.cwd, "package.json")) ? (nodeModules(root, p.cwd) ?? (need === null && owns.length > 0 ? "node_modules" : null)) : null;
    return { name: p.name, folder: p.folder, command: shown(root, p), page: p.page, port: p.port, uses: need ? null : python && "env" in python ? (python.env?.name ?? null) : node, needs: need && { text: need.text, command: need.command } };
  }

  /** What has to be installed before this can start. */
  private needOf(root: string, owns: readonly string[], p: Part): Need | null {
    if (p.kind === "python") {
      const python = this.pythonOf(root, p);
      if ("ask" in python || (python.env === null && python.said) || (python.env !== null && !python.env.broken)) return null;
      return pythonNeed(root, this.placeOf(root, p), p.name);
    }
    // One file of a folder that asks for no packages runs as it is.
    if (p.words[0] === "node" && !/"(dev|peer|optional)?dependencies"\s*:\s*\{\s*"/i.test(readSmall(join(p.cwd, "package.json")))) return null;
    const install = this.installOf(root, relative(root, p.cwd), owns);
    if (!install) return null;
    const at = lockOf(repoAbove(root, p.cwd), p.cwd).folder;
    return { text: `${p.name} needs packages that are not installed yet. They go into ${relative(root, join(at, "node_modules"))}.`, steps: [install], at, env: {}, command: install.join(" ") };
  }

  // ---------- starting ----------

  private async run(s: Side, chatFolder: string): Promise<void> {
    const { signal } = s.over;
    const { from } = s;
    if (s.which === "before") await this.deps.snapshots.putAt(chatFolder, s.sha!, s.root);
    if (isElsewhere(s.command)) return this.show(s, s.command.port!);
    if (!s.plan) {
      const folder = join(s.root, s.command.folder);
      if (!isFolder(folder)) throw new AppError("conflict", s.which === "before" ? "The page was not there before." : `There is no folder ${s.command.folder} in this chat's files.`);
      s.proxy = await startProxy(portsFor(s.key));
      s.proxy.to({ folder });
      return this.ready(s, folderName(s.command.folder));
    }
    const { parts } = s.plan;
    if (s.which === "before" && parts.some((p) => missingOf(s.root, p) !== null)) throw new AppError("conflict", "The page was not there before.");
    // The chat's start may be bringing them right now.
    if (s.which === "now") await this.deps.packages?.ready(chatFolder);
    if (from !== null && s.which === "now") s.closes = [from, ...s.also].flatMap((f) => [...closedFor(f), ...settingsClosed(f)]);
    if (from !== null) await this.bring(s, from, parts);
    if (signal.aborted) return;
    // The files from before have no packages of their own in git; Python's are used where they are.
    const pythons = parts.map((p, i) => (p.kind === "python" ? this.pythonOf(s.which === "now" ? s.root : chatFolder, s.which === "now" ? p : moved(s.plan!, s.root, chatFolder).parts[i]!) : null));
    const each = parts.map((p, i) => (s.which === "before" && pythons[i] ? null : this.needOf(s.root, [], p)));
    const never = (n: Need | null): n is Need => n !== null && (n.steps.length === 0 || !this.canInstall(s, n));
    // Picked one by one by the user: what is missing for one does not keep the others from starting.
    const alone = idsOf(s.command.entry) !== null && !each.every(never);
    const needs = each.filter((n): n is Need => n !== null && !(alone && never(n)));
    for (const need of needs.filter((n, i) => needs.findIndex((o) => o.at === n.at && o.command === n.command) === i)) {
      if (never(need)) throw new Missing(need);
      await this.install(s, need);
      if (signal.aborted) return;
    }
    // It starts by itself later on, without the list being seen.
    const bare = s.plan.without.filter((w) => w.bare).map((w) => w.name);
    if (bare.length > 0) s.notes.push(`Started without ${listed(bare)}: the packages are not installed yet. To install and start ${bare.length === 1 ? "it" : "one"}, pick it under “Change how it starts”.`);
    this.pythons.look(s.root);
    const ordered = parts.filter((p) => p.page).sort((a, b) => b.score - a.score);
    s.parts = [...ordered, ...parts.filter((p) => !p.page)].map((p, i) => running(p, String(i)));
    for (const [i, r] of s.parts.filter((x) => x.part.page).entries()) r.proxy = await startProxy(portsFor(i === 0 ? s.key : `${s.key}:${r.part.name}`));
    if (signal.aborted) return void (await Promise.all(s.parts.map((r) => r.proxy?.close())));
    this.go(s, "starting");
    let held = 0;
    s.watch = setInterval(() => {
      const now = s.parts.reduce((n, r) => n + r.held.list().length, 0);
      if (now !== held) this.deps.changes.tell("preview");
      held = now;
    }, 1000);
    s.watch.unref();
    if (s.plan.step !== null && s.which === "now") {
      await this.runStep(s);
      if (signal.aborted) return;
    }
    const all = s.parts.filter((r) => !r.step).map((r) => {
      const at = parts.indexOf(r.part);
      const need = each[at] ?? null;
      if (alone && never(need)) return this.failPart(s, r, new Missing(need));
      const python = pythons[at] ?? null;
      return this.runPart(s, r, python && "env" in python ? python.env : null).catch((err: unknown) => {
        if (signal.aborted || r.over.signal.aborted) return;
        // By itself it is the whole preview.
        if (s.parts.length === 1) throw err;
        this.failPart(s, r, err);
      });
    });
    await Promise.all(all);
    if (signal.aborted) return;
    if (parts.length === 0) {
      const step = s.parts.find((r) => r.id === "step");
      if (step?.state === "failed") throw new AppError("internal", step.problem ?? "It could not be started.");
      return;
    }
    if (s.parts.filter((r) => !r.step).every((r) => r.state === "failed")) throw new AppError("internal", "None of the programs could be started.");
  }

  private async install(s: Side, need: Need, beside = false): Promise<void> {
    if (!beside) this.go(s, "installing");
    const python = /(^|\/)(python3?|uv|poetry|pipenv|conda)$/.test(need.steps[0]![0]!);
    // One that is shared with the user's folder gets its own first.
    if (python && s.which === "now") await this.deps.packages?.before(s.root, "pip install");
    // npm takes what is there for whole, so what stopped halfway goes first.
    if (!python && s.which === "now" && this.isCopy(s.root) && isCutOff(repoAbove(s.root, need.at), need.at)) await rm(join(need.at, "node_modules"), { recursive: true, force: true, maxRetries: 3 });
    const held = new Held();
    try {
      for (const step of need.steps) {
        s.lines.push(`$ ${step.map((w) => (w.startsWith(`${s.root}${sep}`) ? relative(s.root, w) : w)).join(" ")}`);
        const env = { ...withPython(this.plainEnv(held), null), ...need.env };
        const code = await this.spawn(s, step, need.at, env, { name: "install", held, started: (p) => (s.installing = p) });
        s.lines.push(...(s.installing?.lines ?? []));
        s.installing = null;
        if (s.over.signal.aborted) return;
        if (code !== 0) throw new AppError("internal", code === null ? `The packages could not be installed: ${step[0]} is not on this computer. Install it, then start again.` : `The packages could not be installed with ${need.command}.`);
      }
    } finally {
      held.end();
    }
  }

  private async runPart(s: Side, r: Running, python: PythonEnv | null): Promise<void> {
    const { taken } = s;
    const signal = AbortSignal.any([s.over.signal, r.over.signal]);
    const { part } = r;
    const { env, hide } = this.envFor(s, part, r.held, python);
    if (part.envFile !== null && hide === null) s.notes.push(existsSync(part.envFile) ? `The settings file ${relative(s.root, part.envFile)} leads to a place that is not this project, so ${part.name} starts without it. Choose the folder it is in under “Where it is set up” in the menu of the repo.` : `The settings file ${relative(s.root, part.envFile)} is not there, so ${part.name} starts without it. If you have it in another folder of this project, choose that one under “Where it is set up” in the menu of the repo.`);
    for (let again = false; ; again = true) {
      const { words, port, more } = await this.portFor(s, r, env, taken);
      if (signal.aborted) return;
      r.first.push(`$ ${words.map((w) => w.replaceAll(`${s.root}/`, "")).join(" ")}`);
      const ended = this.spawn(s, words.map((w) => fillEnv(w, env)), part.cwd, { ...env, ...more }, { name: part.name, held: r.held, hide: hide ?? [], started: (p) => (r.program = p) });
      const failed = (code: number | null, words: string) => {
        const lines = r.program?.lines.slice(-30) ?? [];
        if (lines.some((l) => /could not find a production build|did you build your project/i.test(l))) {
          const said = s.command.entry === undefined ? s.command.command : part.words.join(" ");
          return new AppError("conflict", `“${said}” shows a finished build of the page, and there is none here yet. Press “Change how it starts” and pick ${hasDev(part.cwd) ? "the one with “dev”" : "another way"}, or build the page first.`);
        }
        const module = lines.map((l) => /No module named '?([\w-]+)/.exec(l)?.[1]).findLast(Boolean);
        const need = module && part.kind === "python" && !existsSync(join(part.cwd, module)) && s.which === "now" ? pythonNeed(s.root, this.placeOf(s.root, part), part.name, true) : null;
        if (need) return new Missing({ ...need, text: python ? `${part.name} needs the Python package “${module}”, which is not in ${python.name}. ${need.command === "" ? "" : "It can be installed now."}`.trim() : need.text });
        return new AppError("internal", code === null ? "The program could not be started. Check the command." : words);
      };
      if (!part.page) {
        r.state = "running";
        this.deps.changes.tell("preview");
        const code = await ended;
        if (signal.aborted) return;
        if (code !== 0) throw failed(code, `${part.name} ended with an error.`);
        r.state = "ended";
        return this.deps.changes.tell("preview");
      }
      const found = await Promise.race([this.waitFor(s, r, port), ended]);
      if (signal.aborted) return;
      if (typeof found === "object" && found !== null) {
        r.at = found;
        r.known = part.port ?? usualPort(s.command.command, part.cwd);
        this.join(s, r);
        r.address = `localhost:${found.port}`;
        r.state = "ready";
        this.programs.look();
        this.deps.changes.tell("preview");
        const code = await ended;
        if (signal.aborted) return;
        throw new AppError("internal", `The page's program ended by itself${code === null || code === 0 ? "" : ", with an error"}.`);
      }
      // Somebody took the port in between.
      if (!again && s.command.port === null && r.program?.lines.slice(-30).some((l) => /EADDRINUSE|address already in use|port \d+ is (already )?in use|port is already in use/i.test(l))) {
        taken.add(port);
        continue;
      }
      throw failed(found, "The page's program ended before it showed anything.");
    }
  }

  /** The words with the port in them. A free one for a page by itself; the one others know for programs that belong together. */
  private async portFor(s: Side, r: Running, env: Record<string, string>, taken: Set<number>): Promise<{ words: string[]; port: number; more: Record<string, string> }> {
    const { part } = r;
    const said = (words: readonly string[], port: number) => words.map((w) => w.replaceAll("{port}", String(port)));
    if (s.command.entry === undefined) {
      const own = s.command.port;
      // Else the page of another program would be shown as this one.
      if (own !== null && (await isTaken(own))) throw new AppError("conflict", `Port ${own} is in use by another program. Stop that one, or leave the port empty to get a free one. If it is this page, already running, leave the command empty.`);
      const port = own ?? (await freePort());
      return { words: withPort(s.command.command, part.cwd, port), port, more: { PORT: String(port) } };
    }
    if (!part.page) return { words: part.words, port: 0, more: {} };
    const wanted = part.port;
    const move = part.words.some((w) => w.includes("{port}")) ? (n: number) => said(part.words, n) : portIn(part.words, part.cwd).move;
    if (wanted === null) {
      const port = await freePort();
      return { words: move ? move(port) : part.words, port, more: env.PORT === undefined ? { PORT: String(port) } : {} };
    }
    const mine = s.which === "now" && !taken.has(wanted) && !isAppPort(wanted);
    taken.add(wanted);
    if (mine && !(await isTaken(wanted))) return { words: said(part.words, wanted), port: wanted, more: { PORT: String(wanted) } };
    if (!move && env.PORT === undefined) throw new AppError("conflict", `Port ${wanted} is in use by another program, and ${part.name} can't be started on another one. Stop that one, then start again.`);
    const port = await freePort();
    if (s.which === "now") {
      const asking = s.parts.filter((o) => o !== r && this.pointsAt(s, o.part, wanted)).map((o) => o.part.name);
      s.notes.push(`Port ${wanted} is in use by another program, so ${part.name} runs at port ${port} for now.${asking.length > 0 ? ` ${asking.join(" and ")} ${asking.length === 1 ? "has" : "have"} port ${wanted} written in ${asking.length === 1 ? "its" : "their"} settings and will reach that other program instead. Stop it, then start again.` : s.parts.length > 1 ? ` What looks for it at port ${wanted} doesn't find it there.` : ""}`);
    }
    return { words: move ? move(port) : part.words, port, more: { PORT: String(port) } };
  }

  /** Is another program's port written in the settings this one starts with? Only yes or no comes out of here. */
  private pointsAt(s: Side, part: Part, port: number): boolean {
    const at = new RegExp(`(localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0):${port}\\b`);
    if (Object.values({ ...this.fileEnv(s, part), ...part.env }).some((v) => at.test(v))) return true;
    return ["ts", "js", "mjs", "mts", "cjs"].flatMap((e) => [`next.config.${e}`, `vite.config.${e}`]).concat("package.json").some((f) => at.test(readSmall(join(part.cwd, f))));
  }

  private plainEnv(held: Held): Record<string, string> {
    const env = cleanEnv();
    return { ...env, TERM: "dumb", NO_COLOR: "1", FORCE_COLOR: "0", BROWSER: "none", CI: "", /* Else it leaves a program behind when it ends. */ NEXT_TELEMETRY_DISABLED: "1", PYTHONUNBUFFERED: "1", ...held.env, PATH: [standIns(this.deps.dataDir), env.PATH ?? ""].join(delimiter) };
  }

  /** Null = the file it names is not there. What is in it goes to its program and nowhere else. */
  private fileEnv(s: Pick<Side, "root" | "from" | "also">, part: Part): Record<string, string> | null {
    if (part.envFile === null) return {};
    // Not in the copy: the user's own folder has it. Never one from outside of both, unless it is the same file in another folder with the same repo.
    for (const [root, path] of [[s.root, part.envFile], ...[...(s.from === null ? [] : [s.from]), ...s.also].map((f) => [f, join(f, relative(s.root, part.envFile!))])] as [string, string][]) {
      try {
        if ((!realpathSync(path).startsWith(`${realpathSync(root)}${sep}`) && !isInSameRepo(realpathSync(path), relative(s.root, part.envFile), s.from ?? s.root)) || statSync(path).size > 1024 * 1024) continue;
        return parseEnv(readFileSync(path, "utf8")) as Record<string, string>;
      } catch {
        // not there
      }
    }
    return null;
  }

  private envFor(s: Side, part: Part, held: Held, python: PythonEnv | null = null): { env: Record<string, string>; hide: string[] | null } {
    const base = withPython(this.plainEnv(held), python);
    const file = this.fileEnv(s, part);
    // Scripts that know VS Code keep to its output; anywhere else they open windows.
    const env: Record<string, string> = { ...base, ...(s.command.entry === undefined ? {} : { TERM_PROGRAM: "vscode" }), ...file };
    for (const [k, v] of Object.entries(part.env)) env[k] = fillEnv(v, env);
    const bins = [...upTo(s.root, part.cwd)].map((at) => join(at, "node_modules", ".bin")).filter((at) => part.kind === "node" && existsSync(at));
    env.PATH = [standIns(this.deps.dataDir), ...(python === null || python.broken ? [] : [join(python.home, "bin")]), ...bins, ...(part.kind === "python" ? [] : [this.pythons.look(s.root)]), env.PATH ?? ""].join(delimiter);
    return { env, hide: file === null ? null : Object.values(file).filter((v) => v.length >= 6 && !/^(true|false|\d{1,6}|(https?:\/\/)?(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?\/?)$/i.test(v)) };
  }

  /** A page that runs already. It is only looked at: nothing of it is started or ended here. */
  private async show(s: Side, port: number): Promise<void> {
    const { signal } = s.over;
    const found = await look(port, signal);
    if (signal.aborted) return;
    if (!found) throw new AppError("conflict", `Nothing answers at localhost:${port}. Start the page there, then start the preview again.`);
    s.proxy = await startProxy(portsFor(s.key));
    s.proxy.to({ host: found.host, port, usual: port });
    this.ready(s, `localhost:${port}`);
    for (let missed = 0; missed < 2; ) {
      await new Promise((r) => setTimeout(r, THERE_MS).unref());
      if (signal.aborted) return;
      missed = (await isOpen(port, found.host)) ? 0 : missed + 1;
    }
    if (!signal.aborted) throw new AppError("conflict", `The page at localhost:${port} does not answer any more. Start it there, then start the preview again.`);
  }

  /** What git doesn't have: packages, and files with settings of this computer. */
  private async bring(s: Side, from: string, parts: readonly Part[]): Promise<void> {
    for (const p of parts) {
      for (const at of new Set([lockOf(repoAbove(s.root, p.cwd), p.cwd).folder, p.cwd])) {
        const repo = repoAbove(s.root, at);
        const brought = await bringNode(repo, join(from, relative(s.root, repo)), at, { strict: s.which === "now", signal: s.over.signal });
        // The chat's own may be on their way just now.
        if (s.which === "before" && s.own !== null && !existsSync(join(at, "node_modules"))) await bringNode(repo, join(s.own, relative(s.root, repo)), at, { strict: false, signal: s.over.signal });
        if (s.which === "now") this.deps.packages?.kept(repo, brought);
        if (s.over.signal.aborted) return;
      }
    }
    if (!s.command.withFiles) return;
    if (s.which === "now" && this.deps.packages) await this.deps.packages.bringSettings(from, s.root);
    else await bringSettings(from, s.root, {}, halfOf(s.root), s.which === "before", s.own);
  }

  /** Runs it and keeps what it writes. Gives back its exit code; null = it never ran. */
  private spawn(s: Side, [command = "", ...args]: string[], cwd: string, env: Record<string, string>, { name, held, hide = [], keep = false, started }: { name: string; held: Held; hide?: string[]; keep?: boolean; started: (p: Program) => void }): Promise<number | null> {
    // A Mac has no `python`, only `python3`.
    const word = command === "python" && !(isWindows() ? hasProgram("python", env) : (env.PATH ?? "").split(delimiter).some((d) => existsSync(join(d, "python")))) ? "python3" : command;
    // An agent can write what runs here.
    const [program, words] = locked(word, args, { env, cwd, open: [s.root], closed: { roots: [], rules: s.closes } });
    const p = this.programs.start({
      owner: s.key,
      name,
      argv: [program, ...words],
      cwd,
      env,
      hide,
      leftovers: keep ? "keep" : "end",
      onOutput: (text) => {
        for (const line of text.split("\n")) held.heard(line);
        // A page that is there is not asked for again with every line; what it says is looked at now and then.
        const calm = s.parts.length > 0 && s.parts.every((r) => r.state !== "starting");
        if (calm && Date.now() - s.told < 2000) return;
        s.told = Date.now();
        this.deps.changes.tell("preview");
      },
    });
    started(p);
    return p.ended;
  }

  /** The port that was given, or the one it took instead; the one with a page before one without. */
  private async waitFor(s: Side, r: Running, given: number): Promise<{ host: string; port: number } | null> {
    const started = Date.now();
    let answers: { host: string; port: number } | null = null;
    let answeredAt = 0;
    for (let round = 0; !s.over.signal.aborted && r.program?.state === "running"; round++) {
      const ports = round % 4 === 3 || answers !== null ? [...new Set([given, ...(await portsOf(r.program.pid))])] : [given];
      for (const port of ports) {
        const at = await look(port, s.over.signal);
        if (!at) continue;
        if (at.page) return at;
        answers ??= at;
        if (answeredAt === 0) answeredAt = Date.now();
      }
      // An API beside the page is often faster than the page.
      if (answers && Date.now() - answeredAt > (s.parts.length > 1 ? 3000 : 15_000)) return answers;
      if (Date.now() - started > START_MS) throw new AppError("internal", "The page did not come within 5 minutes.");
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    return new Promise(() => {});
  }

  private installOf(root: string, folder: string, owns: readonly string[]): string[] | null {
    const at = join(root, folder);
    if (!existsSync(join(at, "package.json"))) return null;
    const repo = repoAbove(root, at);
    const lock = lockOf(repo, at);
    if ((existsSync(join(at, "node_modules")) || existsSync(join(lock.folder, "node_modules"))) && !(this.isCopy(root) && isCutOff(repo, at))) return null;
    const has = (theirs: string) => isFolder(join(theirs, relative(repo, lock.folder), "node_modules")) && !isCutOff(theirs, join(theirs, relative(repo, lock.folder))) && sameLock(repo, theirs, lock.folder);
    if (owns.some((f) => has(join(f, relative(root, repo))))) return null;
    return installCommand(lock.manager);
  }

  // ---------- small things ----------

  private go(s: Side, state: Side["state"]): void {
    s.state = state;
    this.deps.changes.tell("preview");
  }

  private ready(s: Side, address: string): void {
    s.address = address;
    this.go(s, "ready");
  }

  private fail(s: Side, problem: string): void {
    s.problem = problem;
    for (const r of s.parts) {
      if (r.program) void this.programs.stop(r.program);
      void r.proxy?.close();
      r.proxy = null;
      if (r.state !== "ended") r.state = "failed";
    }
    void s.proxy?.close();
    s.proxy = null;
    this.go(s, "failed");
  }

  private async end(s: Side): Promise<void> {
    if (this.all.get(s.key) !== s) return;
    this.all.delete(s.key);
    s.over.abort();
    clearInterval(s.watch);
    this.deps.changes.tell("preview");
    await this.programs.stopAll(s.key);
    await Promise.all([s.proxy, ...s.parts.map((r) => r.proxy)].map((p) => p?.close()));
    await s.done.catch(() => {});
    // Something may have begun in the last moment.
    await this.programs.stopAll(s.key);
    for (const r of s.parts) r.held.end();
    if (s.which === "before") {
      await rm(s.root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      await rm(`${s.root}.index`, { force: true }).catch(() => {});
    }
  }

  private get beforeFolder(): string {
    return join(this.deps.dataDir, "previews");
  }

  private thread(threadId: string): Thread {
    const thread = this.deps.store.getThread(threadId);
    if (!thread) throw threadNotFound();
    return thread;
  }

  /** The user's own folder of the repo, when the chat works in a copy. */
  private ownFolder(thread: Thread, path: string): string | null {
    const root = this.deps.store.getProject(thread.projectId)?.rootPath;
    return root === undefined || root === path || !isFolder(root) ? null : root;
  }

  /** Where a copy gets what git doesn't have, the user's own folder first. Empty = the chat works in that one itself. */
  private setupOf(thread: Thread, path: string): string[] {
    const project = this.deps.store.getProject(thread.projectId);
    return !project || this.ownFolder(thread, path) === null ? [] : setupFolders(project);
  }

  private commandOf(projectId: string): PreviewCommand | null {
    const row = this.deps.db.prepare("SELECT command, folder, port, with_files, entry FROM previews WHERE project_id = ?").get(projectId) as { command: string; folder: string; port: number | null; with_files: number; entry: string | null } | undefined;
    return row ? { command: row.command, folder: row.folder, port: row.port, withFiles: row.with_files === 1, ...(row.entry === null ? {} : { entry: row.entry }) } : null;
  }

  /** Before the last answer that changed files; without one, how the branch began. */
  private wasAnswered(thread: Thread): Was {
    const snapshot = this.deps.store.getSnapshot(thread.id);
    const changed = new Set(snapshot?.checkpoints.filter((c) => c.kind === "after" && (c.files?.length ?? 0) > 0).map((c) => c.runId));
    const run = snapshot?.runs.findLast((r) => changed.has(r.id) && r.undoneAt === null && r.checkpointBefore !== null);
    return run ? { sha: run.checkpointBefore!, is: "answer" } : null;
  }

  /** The same without a long wait: what was known last, and the page is told when it turns out to be different. */
  private async wasSoon(thread: Thread, folder: string): Promise<Was> {
    const answer = this.wasAnswered(thread);
    if (answer) return answer;
    const key = `${thread.id}:${folder}`;
    let known = this.befores.get(key);
    if (!known) this.befores.set(key, (known = { was: null, given: null, on: null, again: false, rest: 0 }));
    const it = known;
    const look = () => {
      const began = Date.now();
      it.again = false;
      it.on = this.was(thread, folder)
        .catch((err: unknown) => (console.error("could not look what was there before", err), it.was))
        .then((was) => {
          const took = Date.now() - began;
          // A program that writes a lot asks with every line.
          it.rest = took > 1000 ? Date.now() + 5 * took : 0;
          [it.was, it.on] = [was, null];
          if (it.again && it.rest === 0) look();
          if (was?.sha !== it.given?.sha) this.deps.changes.tell("preview");
        });
    };
    if (it.on) it.again = true;
    else if (Date.now() >= it.rest) look();
    if (it.on) await Promise.race([it.on, new Promise((r) => setTimeout(r, WAS_MS).unref())]);
    return (it.given = it.was);
  }

  private async was(thread: Thread, folder: string): Promise<Was> {
    const answer = this.wasAnswered(thread);
    if (answer) return answer;
    const { snapshots } = this.deps;
    const start = await snapshots.startOf(thread.id);
    if (start === null) return null;
    const moved = await snapshots.changedSince(folder, start);
    return moved && moved.length > 0 ? { sha: start, is: "branch" } : null;
  }
}

/** Somebody else starts it. */
const isElsewhere = (c: PreviewCommand) => c.command === "" && c.port !== null && c.entry === undefined;
const keyOf = (folder: string, which: Which) => `${which}:${folder}`;
const folderName = (folder: string) => (folder === "" ? "index.html" : `${folder}/index.html`);
const filesIn = async (path: string): Promise<string[]> => (await git(path, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"], { maxBytes: 256 * 1024 * 1024 })).stdout.split("\0").filter(Boolean);
const hasDev = (folder: string) => /"dev"\s*:/.test(readSmall(join(folder, "package.json")));
const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

function folderOf(thread: Thread): { state: "none" } | { state: "missing" | "ready"; path: string } {
  const path = thread.worktreePath;
  if (path === null || thread.worktreeState === "creating") return { state: "none" };
  return { state: isFolder(path) ? "ready" : "missing", path };
}

/** What the saved command starts, with what is found now. Null = its entry is gone. */
function planOf(root: string, c: PreviewCommand, found: Found): Plan | null {
  const ids = idsOf(c.entry);
  if (ids !== null) {
    const plans = ids.flatMap((id) => planOf(root, { ...c, entry: id }, found) ?? []);
    const parts: Part[] = [];
    for (const p of plans.flatMap((x) => x.parts)) if (!parts.some((o) => isSame(o, p))) parts.push(parts.some((o) => o.name === p.name) ? { ...p, name: `${p.name} (${p.folder || "top folder"})` } : p);
    const step = plans.find((p) => p.step !== null);
    return parts.length === 0 && !step ? null : { id: c.entry!, kind: "all", name: plans.map((p) => p.name).join(", "), command: c, parts, step: step?.step ?? null, stepIn: step?.stepIn ?? null, without: [] };
  }
  // The user's own command among several.
  const typed = found.plans.some((p) => p.id === c.entry) ? null : /^app:([^:]*):([^]+)$/.exec(c.entry ?? "");
  if (typed) return planOf(root, { command: typed[2]!, folder: typed[1]!, port: null, withFiles: c.withFiles }, found);
  if (c.entry !== undefined) return found.plans.find((p) => p.id === c.entry) ?? null;
  const name = c.folder === "" ? "The page" : c.folder.split("/").at(-1)!;
  const known = found.plans.find((p) => p.kind === "app" && p.command.command === c.command && p.command.folder === c.folder);
  return { id: "", kind: "app", name, command: c, parts: c.command === "" ? [] : [{ ...partOf(root, c, known?.name ?? name), port: c.port ?? partOf(root, c, name).port }], step: null, stepIn: null, without: [] };
}
function missing(root: string, plan: Plan, c: PreviewCommand, inner: readonly string[]): string | null {
  if (plan.parts.length === 0 && c.command === "" && c.entry === undefined) return isFolder(join(root, c.folder)) ? null : `The folder ${c.folder} is not in this chat's files.`;
  for (const p of plan.parts) {
    const gone = missingOf(root, p, inner);
    if (gone !== null) return gone;
  }
  return null;
}
/** The same in another folder. */
function moved(plan: Plan, from: string, to: string): Plan {
  const at = (text: string) => (text === from ? to : text.replaceAll(`${from}/`, `${to}/`));
  return { ...plan, parts: plan.parts.map((p) => ({ ...p, cwd: at(p.cwd), words: p.words.map(at), python: p.python && at(p.python), envFile: p.envFile && at(p.envFile), env: Object.fromEntries(Object.entries(p.env).map(([k, v]) => [k, at(v)])) })) };
}
const running = (part: Part, id: string): Running => ({ id, part, step: id === "step", state: "starting", first: [], program: null, proxy: null, at: null, known: part.port, address: null, problem: null, needs: null, held: new Held(), over: new AbortController() });
const tasksOf = ({ file, workspace, names }: NonNullable<Plan["stepIn"]>): Task[] | null => {
  const all = names.map((n) => readTask(file, workspace, n, shell()));
  return all.includes(null) ? null : all.flatMap((t) => t!);
};
const patternOf = (text: string): RegExp | null => {
  try {
    return new RegExp(text);
  } catch {
    return null;
  }
};
/** As it is typed. What the shell fills in stays to be filled in. */
const inShell = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : w.includes("${env:") ? `"${w.replace(/["\\`]|\$(?!\{env:)/g, "\\$&").replace(/\$\{env:([^}]+)\}/g, "${$1}")}"` : `'${w.replaceAll("'", "'\\''")}'`);
const isSame = (a: Part, b: Part) => a.cwd === b.cwd && a.words.join(" ") === b.words.join(" ");
const NEVER = { id: "" } as Program;
/** For the user: without the long way to the repo. */
const shown = (root: string, p: Part) => p.words.map((w) => w.replaceAll(`${p.cwd}/`, "").replaceAll(`${root}/`, "")).join(" ").replace(/\s*\S*\{port\}/, "").replace(/ --(server\.)?port$/, "");
const nodeModules = (root: string, folder: string): string | null => {
  for (const at of upTo(root, folder)) if (existsSync(join(at, "node_modules"))) return relative(root, join(at, "node_modules"));
  return null;
};
const shell = () => (isWindows() ? windowsShell() : /\/(zsh|bash)$/.test(process.env.SHELL ?? "") && existsSync(process.env.SHELL!) ? process.env.SHELL! : ["/bin/zsh", "/bin/bash", "/bin/sh"].find((x) => existsSync(x))!);

const partView = (r: Running): PreviewPart => ({ id: r.id, name: r.part.name, folder: r.part.folder, state: r.state, page: r.part.page, step: r.step, port: r.state === "ready" ? (r.proxy?.port ?? null) : null, address: r.state === "ready" ? r.address : null, lines: [...r.first, ...(r.program?.lines ?? [])].slice(-SHOWN_LINES), problem: r.problem, needs: r.needs && { text: r.needs.text, command: r.needs.command } });

function view(s: Side | undefined): PreviewSide {
  if (s === undefined) return { state: "off", port: null, address: null, lines: [], problem: null, startedAt: null, parts: [], notes: [], needs: null };
  const held = s.parts.flatMap((r) => (r.held.list().length === 0 ? [] : [`${r.part.name} wanted to open ${listed(r.held.list())}. That was held back: nothing opens from here. What it writes is in its output.`]));
  const all = { startedAt: s.startedAt, notes: [...s.notes, ...held], needs: s.needs && { text: s.needs.text, command: s.needs.command }, parts: s.parts.map(partView) };
  const main = s.parts.find((r) => r.part.page && r.state !== "failed" && r.state !== "ended") ?? s.parts.find((r) => r.part.page) ?? null;
  const lines = [...s.lines, ...(s.installing?.lines ?? []), ...(main ? [...main.first, ...(main.program?.lines ?? [])] : (s.parts[0] ? partView(s.parts[0]).lines : []))].slice(-SHOWN_LINES);
  if (s.state !== "starting" || s.parts.length === 0) return { ...all, state: s.state, port: s.state === "ready" ? (s.proxy?.port ?? null) : null, address: s.address, lines, problem: s.problem };
  const before = s.parts.find((r) => r.id === "step" && r.state === "running");
  if (before && (!main || main.first.length === 0)) return { ...all, state: "starting", port: null, address: null, lines: partView(before).lines, problem: null };
  if (main && main.state !== "ended") return { ...all, state: main.state === "ready" ? "ready" : main.state === "failed" ? "failed" : "starting", port: main.state === "ready" ? main.proxy!.port : null, address: main.address, lines, problem: main.problem };
  return { ...all, state: "ready", port: null, address: null, lines, problem: null };
}

/** Always the same ones first, so what the page keeps in the browser is there again next time. */
function portsFor(key: string): number[] {
  const n = createHash("sha256").update(key).digest().readUInt32BE(0);
  return [0, 1, 2, 3, 4].map((i) => 21_000 + ((n + i * 7919) % 20_000));
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

/** What these processes can be reached at, where each runs, and what it is called. */
async function listening(pids: readonly number[]): Promise<{ port: number; cwd: string; name: string }[]> {
  if (pids.length === 0) return [];
  // Windows has no lsof, and no way to tell the folder a program runs in: it is named by its program.
  if (isWindows()) return [...(await portsOnWindows(pids))].map(([port, name]) => ({ port, name, cwd: "" }));
  const r = await exec("lsof", ["-nP", "-a", "-p", pids.join(","), "-iTCP", "-sTCP:LISTEN", "-Fpcn"], { timeoutMs: 5000 });
  const found = new Map<number, { pid: string; name: string }>();
  let [pid, name] = ["", ""];
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("p")) pid = line.slice(1);
    else if (line.startsWith("c")) name = line.slice(1);
    const port = /^n.*:(\d+)$/.exec(line)?.[1];
    if (port !== undefined && !found.has(Number(port))) found.set(Number(port), { pid, name });
  }
  return Promise.all([...found].map(async ([port, { pid, name }]) => ({ port, name, cwd: /^n(.*)$/m.exec((await exec("lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"], { timeoutMs: 5000 })).stdout)?.[1] ?? "" })));
}

/** Where this program and those it started can be reached. */
async function portsOf(pid: number | undefined): Promise<number[]> {
  if (pid === undefined) return [];
  const pids = withDescendants(listProcesses(), [pid]).map((p) => p.pid);
  if (isWindows()) return [...(await portsOnWindows(pids)).keys()].sort((a, b) => a - b);
  const r = await exec("lsof", ["-nP", "-a", "-p", pids.join(","), "-iTCP", "-sTCP:LISTEN", "-Fn"], { timeoutMs: 5000 });
  return [...r.stdout.matchAll(/^n.*:(\d+)$/gm)].map((m) => Number(m[1])).sort((a, b) => a - b);
}

/** Windows: the ports these processes listen on, each with the name of its program. */
async function portsOnWindows(pids: readonly number[]): Promise<Map<number, string>> {
  const { held, names } = await heldOnWindows((program, args) => exec(program, args, { timeoutMs: 5000 }));
  return listenersOf(held, names, pids);
}

const isOpen = (port: number, host: string) =>
  new Promise<boolean>((done) => {
    const s = connect(port, host);
    const say = (yes: boolean) => (s.destroy(), done(yes));
    s.setTimeout(1000, () => say(false)).on("connect", () => say(true)).on("error", () => say(false));
  });

const isTaken = async (port: number) => (await isOpen(port, "127.0.0.1")) || (await isOpen(port, "::1"));

/** Null = nothing answers there. */
async function look(port: number, signal: AbortSignal): Promise<{ host: string; port: number; page: boolean } | null> {
  for (const host of ["127.0.0.1", "::1"]) {
    if (!(await isOpen(port, host))) continue;
    const from = await new Promise<IncomingMessage | null>((done) => {
      // The first answer can take long: everything is put together only then.
      const r = get({ host, port, path: "/", headers: { host: `localhost:${port}`, accept: "text/html" }, signal, timeout: 60_000 }, done);
      r.on("timeout", () => r.destroy()).on("error", () => done(null));
    });
    if (!from) continue;
    from.on("error", () => {}).destroy();
    return { host, port, page: /text\/html/.test(from.headers["content-type"] ?? "") || [301, 302, 303, 307, 308].includes(from.statusCode ?? 0) };
  }
  return null;
}
