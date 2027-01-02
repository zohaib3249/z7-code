import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, globSync, mkdirSync, openSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, relative, sep } from "node:path";
import type { FlowJob, FlowStep } from "../../../shared/workflows.ts";
import { AppError } from "../lib/errors.ts";
import type { Fence } from "../lib/lock.ts";
import { realPath } from "../lib/realPath.ts";
import { ACTIONS, whyNot } from "./actions.ts";
import type { Code } from "./code.ts";
import { asText, ExprError, filled, filledText, holds, type Scope, truthy, type Value } from "./expr.ts";
import type { JobLog } from "./log.ts";
import { Processes } from "./process.ts";
import { listOf, type Map as Fields, mapOf, WorkflowError } from "./read.ts";
import type { Services } from "./services.ts";
import { system } from "../system/index.ts";
import { find, gitBash, searchPath } from "./versions.ts";
import { readYaml } from "../lib/yaml.ts";

const USUAL_MINUTES = 360;
const MAX_FILE = 5 * 1024 * 1024;
const MAX_SHOWN = 60;
/**
 * What package managers keep of earlier downloads, so nothing is fetched twice. The rest of the home folder is one of
 * the job's own.
 */
const KEPT = [".npm/_cacache", "Library/pnpm/store", "Library/Caches/pnpm", "Library/Caches/Yarn", ".yarn/berry/cache", ".bun/install/cache", "Library/Caches/pip", "Library/Caches/pypoetry/cache", "Library/Caches/pypoetry/artifacts", ".cache/uv", ".cache/pre-commit", "go/pkg/mod", "Library/Caches/go-build", ".cargo/registry", ".m2/repository", ".gradle/caches", ".gradle/wrapper", ".pub-cache", ".gem", "Library/Caches/ms-playwright", "Library/Caches/Cypress", "Library/Caches/electron"];
/** Only looked at. */
const LOOKED = [".rustup"];

export interface JobInput {
  row: FlowJob;
  /** The job as it stands in the file. */
  given: Fields;
  /** `github`, `needs`, `matrix`, `strategy`, `inputs`, `vars`, `secrets`. */
  contexts: Record<string, Value>;
  env: Value;
  defaults: Fields;
  /** Its own folder, deleted afterwards. */
  root: string;
  /** Small programs that stand in for some that are not on a Mac. */
  standIns: string;
  code: Code;
  /** Where upload-artifact puts things. */
  files: string;
  services: Services;
  /** Where the user's own databases are. */
  closedPorts: readonly number[];
  log: JobLog;
  signal: AbortSignal;
  changed(): void;
  summary(text: string): void;
}

export interface StepOut {
  ok: boolean;
  outputs?: Record<string, string>;
  /** Why it was not run. */
  notHere?: string;
  note?: string;
}
/** Where a step stands: right in the job, or in an action that is made of steps. */
interface Frame {
  steps: { [id: string]: Value };
  inputs: Value;
  env: Record<string, string>;
  failed: boolean;
  defaults: Fields;
  action: string | null;
}

export type JobResult = "success" | "failure" | "cancelled";

export class Job {
  readonly given: JobInput;
  readonly workspace: string;
  readonly temp: string;
  readonly home: string;
  readonly bin: string;
  /** Added by steps, for those after them. */
  readonly env: Record<string, string> = {};
  /** Venvs it was given a copy of, in its folder, and the Python the job set up: they are put onto it. */
  readonly venvs: string[] = [];
  python: { program: string; version: string } | null = null;
  readonly paths: string[] = [];
  readonly processes: Processes;
  readonly signal: AbortSignal;
  private readonly tooLong = new AbortController();
  private readonly after: { step: number; run(): Promise<unknown> }[] = [];
  private step = 0;
  private quiet: string | null = null;
  private current: AbortSignal;
  /** Ends with the job, or when the step it is in takes too long. */
  get stepSignal(): AbortSignal {
    return this.current;
  }
  /** What else has to be known of the step that runs, from its lines. */
  private refused: string | null = null;

  constructor(given: JobInput) {
    this.given = given;
    const { root, code } = given;
    const name = code.repo.split("/").pop()!;
    this.workspace = join(root, name);
    this.temp = join(root, "_temp");
    this.home = join(root, "_home");
    this.bin = join(root, "_bin");
    this.signal = AbortSignal.any([given.signal, this.tooLong.signal]);
    this.current = this.signal;
    this.processes = new Processes(root, this.fence());
  }

  get code(): Code {
    return this.given.code;
  }

  async run(): Promise<{ result: JobResult; outputs: Record<string, string> }> {
    const { given, row } = { given: this.given.given, row: this.given.row };
    const minutes = Number(filledText(given["timeout-minutes"], { contexts: this.given.contexts })) || USUAL_MINUTES;
    const timer = setTimeout(() => this.tooLong.abort(), minutes * 60_000);
    const frame: Frame = { steps: {}, inputs: this.given.contexts.inputs ?? {}, env: {}, failed: false, defaults: { ...mapOf(this.given.defaults.run), ...mapOf(mapOf(given.defaults).run) }, action: null };
    try {
      this.prepare();
      for (const from of [this.given.env, given.env]) for (const [k, v] of Object.entries(mapOf(from))) frame.env[k] = filledText(v, this.scope(frame));
      const steps = listOf(given.steps).map(mapOf);
      const { names } = this.given.services;
      const first = names === "" ? [] : [`Start ${names}`];
      row.steps = [...first, ...steps.map((s) => nameOf(s))].map((name) => ({ name, state: "waiting", note: null, startedAt: null, endedAt: null }));
      if (first.length > 0) await this.beside(frame);
      for (const [i, s] of steps.entries()) await this.inJob(i + first.length, s, frame);
      for (const post of this.after.reverse()) if (!this.signal.aborted) ((this.step = post.step), await post.run());
    } catch (err) {
      frame.failed = true;
      row.note = wordsOf(err);
      this.line("error", row.note);
    } finally {
      clearTimeout(timer);
      this.processes.end();
      this.given.log.write();
    }
    if (this.tooLong.signal.aborted && !this.given.signal.aborted) {
      const words = `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
      row.note = `It ran out of time: the workflow gives this job ${words} (timeout-minutes), and it was still working, so it was ended. Give it more time in the workflow, or run less of it at once.`;
      // The step it was at says so; those after it never ran.
      for (const step of row.steps) {
        if (step.state === "stopped" && step.startedAt !== null) Object.assign(step, { state: "failed", note: `Ended here after ${words}, the time the workflow gives this job.` });
        else if (step.state === "stopped" || step.state === "waiting") Object.assign(step, { state: "skipped", note: "Not run: the job ran out of time before it." });
      }
    }
    const outputs: Record<string, string> = {};
    if (!this.signal.aborted) for (const [k, v] of Object.entries(mapOf(given.outputs))) outputs[k] = filledText(v, this.scope(frame));
    return { result: this.given.signal.aborted ? "cancelled" : frame.failed || this.tooLong.signal.aborted ? "failure" : "success", outputs };
  }

  private prepare(): void {
    for (const f of [this.workspace, this.temp, this.home, this.bin]) mkdirSync(f, { recursive: true });
    for (const path of [...KEPT, ...LOOKED]) {
      const real = join(homedir(), path);
      if (!existsSync(real)) continue;
      mkdirSync(dirname(join(this.home, path)), { recursive: true });
      symlinkSync(real, join(this.home, path));
    }
    writeFileSync(join(this.temp, "event.json"), JSON.stringify(mapOf(this.given.contexts.github).event ?? {}, null, 2));
  }

  /** What it wants beside it stands in the first row. */
  private async beside(frame: Frame): Promise<void> {
    const row = this.given.row.steps[0]!;
    Object.assign(row, { state: "running", startedAt: new Date().toISOString() });
    this.given.changed();
    try {
      await this.given.services.begin({ signal: this.signal, line: (kind, text) => (this.line(kind, text), this.given.log.write()) });
      row.state = this.signal.aborted ? "stopped" : "passed";
    } catch (err) {
      frame.failed = true;
      Object.assign(row, { state: "failed", note: wordsOf(err) });
      this.line("error", row.note!);
    }
    row.endedAt = new Date().toISOString();
    this.given.log.write();
    this.given.changed();
  }

  /** One of the job's own steps, with its row. */
  private async inJob(i: number, s: Fields, frame: Frame): Promise<void> {
    const row = this.given.row.steps[i]!;
    this.step = i;
    const end = (state: FlowStep["state"], note: string | null = null) => {
      Object.assign(row, { state, note, endedAt: row.startedAt === null ? null : new Date().toISOString() });
      this.given.changed();
    };
    if (this.signal.aborted) return end("stopped");
    row.startedAt = new Date().toISOString();
    try {
      const out = await this.one(s, frame, () => {
        row.state = "running";
        row.name = nameOf(s, this.scope(frame));
        this.given.changed();
      });
      if (out === null) {
        row.startedAt = null;
        end("skipped", frame.failed ? "Skipped, as a step before it failed." : "Skipped: its condition is not met.");
      } else if (this.signal.aborted) end("stopped");
      else if (out.notHere) end("not_here", out.notHere);
      else end(out.ok ? "passed" : "failed", out.note ?? null);
    } finally {
      this.given.log.write();
    }
  }

  /** Runs a step if it is to be run, and keeps how it went for those after it. Null = skipped. */
  private async one(s: Fields, frame: Frame, begins: () => void = () => {}): Promise<StepOut | null> {
    const id = asText(s.id);
    const keep = (outcome: string, conclusion: string, outputs: Record<string, string> = {}) => {
      if (id !== "") frame.steps[id] = { outputs, outcome, conclusion };
    };
    let out: StepOut;
    const env = { ...frame.env };
    const mayFail = () => truthy(filled(s["continue-on-error"], this.scope(frame, env)));
    try {
      for (const [k, v] of Object.entries(mapOf(s.env))) env[k] = filledText(v, this.scope(frame));
      if (!holds(s.if, this.scope(frame, env))) return keep("skipped", "skipped"), null;
      begins();
      out = await this.timed(Number(filledText(s["timeout-minutes"], this.scope(frame, env))), () => (s.uses === undefined ? this.script(s, frame, env) : this.action(s, frame, env)));
    } catch (err) {
      out = { ok: false, note: wordsOf(err) };
      this.line("error", out.note!);
    }
    if (out.ok) keep("success", "success", out.outputs);
    else if (mayFail()) {
      keep("failure", "success", out.outputs);
      out.note = `${out.note ?? "It failed."} The workflow lets this step fail.`;
    } else {
      keep("failure", "failure", out.outputs);
      frame.failed = true;
    }
    return out;
  }

  private async timed(minutes: number, run: () => Promise<StepOut>): Promise<StepOut> {
    if (!(minutes > 0)) return run();
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(), minutes * 60_000);
    const before = this.current;
    this.current = AbortSignal.any([before, late.signal]);
    try {
      const out = await run();
      return late.signal.aborted ? { ...out, ok: false, note: `It took longer than ${minutes} ${minutes === 1 ? "minute" : "minutes"} and was ended.` } : out;
    } finally {
      this.current = before;
      clearTimeout(timer);
    }
  }

  scope(frame: Frame, env: Record<string, string> = frame.env): Scope {
    const { contexts, row } = this.given;
    return {
      contexts: {
        ...contexts,
        github: { ...mapOf(contexts.github), workspace: this.workspace, action_path: frame.action },
        inputs: frame.inputs,
        env: { ...env, ...this.env },
        steps: frame.steps,
        job: { status: frame.failed ? "failure" : "success", services: this.given.services.context },
        runner: { os: OS, arch: ARCH, temp: this.temp, tool_cache: join(this.temp, "tools"), name: row.name, environment: "self-hosted", debug: "" },
      },
      functions: {
        success: () => !frame.failed,
        failure: () => frame.failed,
        always: () => true,
        cancelled: () => false,
        hashFiles: (...patterns) => this.hash(patterns.map(asText)),
      },
    };
  }

  private hash(patterns: readonly string[]): string {
    const [not, yes] = [patterns.filter((p) => p.startsWith("!")).map((p) => p.slice(1)), patterns.filter((p) => !p.startsWith("!"))];
    const all = this.glob(yes).filter((f) => !this.glob(not).includes(f)).sort();
    if (all.length === 0) return "";
    const sum = createHash("sha256");
    for (const f of all) sum.update(createHash("sha256").update(readFileSync(f)).digest());
    return sum.digest("hex");
  }
  /** Files of the job, never what a link leads to elsewhere. */
  private glob(patterns: readonly string[]): string[] {
    const own = realPath(this.given.root) + sep;
    return [...new Set(patterns.flatMap((p) => globSync(p.replace(`${this.workspace}/`, ""), { cwd: this.workspace })).map((f) => join(this.workspace, f)))].filter((f) => realPath(f).startsWith(own) && statSync(f, { throwIfNoEntry: false })?.isFile());
  }

  // What a step can do ----------------------------------------------------------------------------------------------

  line(kind: "out" | "command" | "group" | "end" | "error" | "warning" | "notice", text: string): void {
    for (const l of text.split("\n")) {
      this.given.log.add(this.step, kind, l);
      if ((kind === "out" || kind === "error") && l.trim() !== "") this.tail = [...this.tail.slice(-39), l.trim()];
    }
  }
  /** The last lines the step at work wrote, to say why it failed. */
  private tail: string[] = [];
  private lastWords(): string {
    const said = [...this.tail].reverse().find((l) => /error|exception|traceback|fatal|failed|not found|denied|refused|cannot|can't|could not/i.test(l)) ?? this.tail.at(-1);
    return said === undefined ? "" : ` Last it said: “${said.length > 300 ? `${said.slice(0, 300)}…` : said}”`;
  }
  addPath(folder: string): void {
    this.paths.unshift(folder);
  }

  /** Closed off like all that agents run, and tighter: it writes in its own folder and knows no sign-in. */
  private fence(): Fence {
    const kept = KEPT.map((f) => join(homedir(), f)).filter(existsSync);
    // Of a program in the home folder, all that belongs to it.
    const programs = searchPath().filter((d) => d.startsWith(homedir() + sep) && !d.startsWith(join(homedir(), ".")) && d.endsWith("/bin") && dirname(d) !== homedir()).map(dirname);
    // Flutter notes in its own folder what it is doing.
    const cache = programs.map((p) => join(p, "bin/cache")).filter(existsSync);
    return { writes: [this.given.root, this.given.files, ...kept, ...cache], but: [], reads: [this.code.folder, this.given.standIns, ...LOOKED.map((f) => join(homedir(), f)), ...programs], sample: [this.given.root, this.code.folder], closedPorts: this.given.closedPorts };
  }

  private vars(env: Record<string, string>): NodeJS.ProcessEnv {
    const { contexts, standIns } = this.given;
    const github = mapOf(contexts.github);
    const names = ["event_name", "sha", "ref", "ref_name", "ref_type", "repository", "repository_owner", "actor", "triggering_actor", "workflow", "workflow_ref", "run_id", "run_number", "run_attempt", "job", "server_url", "api_url", "graphql_url", "head_ref", "base_ref"];
    const own = this.given.services.inEnv({ ...env, ...this.env });
    const path = [...this.paths, this.bin, standIns, ...(own.PATH ? own.PATH.split(delimiter) : []), ...system.places.bashFolders(gitBash()), ...searchPath()];
    return {
      LANG: "en_US.UTF-8",
      USER: process.env.USER ?? "runner",
      LOGNAME: process.env.USER ?? "runner",
      SHELL: gitBash() ?? system.places.bash() ?? "bash",
      CI: "true",
      GITHUB_ACTIONS: "true",
      ...Object.fromEntries(names.map((n) => [`GITHUB_${n.toUpperCase()}`, asText(github[n])])),
      GITHUB_WORKSPACE: this.workspace,
      GITHUB_EVENT_PATH: join(this.temp, "event.json"),
      RUNNER_OS: OS,
      RUNNER_ARCH: ARCH,
      RUNNER_NAME: "z7-code",
      RUNNER_TEMP: this.temp,
      RUNNER_TOOL_CACHE: join(this.temp, "tools"),
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      HOMEBREW_NO_AUTO_UPDATE: "1",
      // It would fetch another pnpm than the one that is here.
      npm_config_manage_package_manager_versions: "false",
      COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
      ...own,
      HOME: this.home,
      TMPDIR: this.temp,
      PATH: [...new Set(path)].join(delimiter),
    };
  }

  exec(command: string, args: readonly string[], { cwd = this.workspace, env = {}, hidden = false }: { cwd?: string; env?: Record<string, string>; hidden?: boolean } = {}): Promise<number | null> {
    // On Windows, Bash and sh are those of Git for Windows, which are not on the path by themselves.
    if (!system.places.runsShebang && (command === "bash" || command === "sh")) command = gitBash() ?? command;
    return this.processes.run({ command, args, cwd, env: this.vars(env), signal: this.current, onLine: (l) => (hidden ? undefined : this.heard(l)) });
  }

  /** A line of a program: most are shown, some are for us. */
  private heard(text: string): void {
    const no = /(?:^|[\s/"'`])(docker|podman|gh|ssh|scp|sftp|kubectl|git-remote-https?|security)\b.*(?:[Oo]peration not permitted|cannot exec|EPERM)|cannot run (ssh)|unable to find remote helper for '(https?)'/.exec(text);
    if (no) this.refused = no[1]?.startsWith("git-remote") || no[2] || no[3] ? "GitHub" : no[1]!;
    const m = /^\s*::([a-zA-Z-]+)(?:\s+([^:]*(?::(?!:)[^:]*)*))?::(.*)$/.exec(text) ?? /^##\[([a-z]+)\]()(.*)$/.exec(text);
    if (this.quiet !== null) {
      if (m?.[1] === this.quiet) this.quiet = null;
      else this.line("out", text);
      return;
    }
    const said = m ? plain(m[3]!) : "";
    const fields = Object.fromEntries((m?.[2] ?? "").split(",").map((p) => [p.slice(0, p.indexOf("=")).trim(), plain(p.slice(p.indexOf("=") + 1)).replaceAll("%3A", ":").replaceAll("%2C", ",")]));
    switch (m?.[1]?.toLowerCase()) {
      case "group":
        return this.line("group", said);
      case "endgroup":
        return this.line("end", "");
      case "error":
      case "warning":
      case "notice":
        return this.line(m[1]!.toLowerCase() as "error", `${fields.title ? `${fields.title}: ` : ""}${said}${fields.file ? ` (${fields.file}${fields.line ? `:${fields.line}` : ""})` : ""}`);
      case "add-mask":
        return this.given.log.hide(said);
      case "set-output":
        this.said[fields.name ?? ""] = said;
        return;
      case "save-state":
        this.state[fields.name ?? ""] = said;
        return;
      case "stop-commands":
        this.quiet = said;
        return;
      case "debug":
      case "add-matcher":
      case "remove-matcher":
      case "echo":
        return;
      default:
        this.line("out", text);
    }
  }
  private said: Record<string, string> = {};
  private state: Record<string, string> = {};

  /** Runs with the files a step writes its results in, and takes them over. */
  private async withFiles(env: Record<string, string>, run: (env: Record<string, string>) => Promise<number | null>): Promise<StepOut & { state: Record<string, string> }> {
    const id = randomUUID();
    const names = ["OUTPUT", "ENV", "PATH", "STEP_SUMMARY", "STATE"] as const;
    const at = Object.fromEntries(names.map((n) => [n, join(this.temp, `${n.toLowerCase()}_${id}`)])) as Record<(typeof names)[number], string>;
    for (const f of Object.values(at)) writeFileSync(f, "");
    [this.said, this.state, this.refused, this.quiet, this.tail] = [{}, {}, null, null, []];
    const code = await run({ ...env, ...Object.fromEntries(names.map((n) => [`GITHUB_${n}`, at[n]])) });
    const outputs = { ...this.said, ...pairs(small(at.OUTPUT)) };
    for (const [k, v] of Object.entries(pairs(small(at.ENV)))) if (!/^(GITHUB_|RUNNER_|HOME$|PATH$|TMPDIR$)/.test(k)) this.env[k] = v;
    for (const p of small(at.PATH).split(/\r?\n/)) if (p !== "") this.addPath(p);
    const summary = small(at.STEP_SUMMARY);
    if (summary.trim() !== "") this.given.summary(summary);
    const state = { ...this.state, ...pairs(small(at.STATE)) };
    if (code === 0) return { ok: true, outputs, state };
    const refused = this.refused as string | null;
    return { ok: false, outputs, state, note: refused === null ? (code === null ? "It was ended." : `It ended with error ${code}.${this.lastWords()}`) : refused === "GitHub" ? "It wants to reach GitHub. Workflows here have no sign-in and send nothing out." : `It uses “${refused}”, which workflows can’t use here.` };
  }

  private async script(s: Fields, frame: Frame, env: Record<string, string>): Promise<StepOut> {
    const scope = this.scope(frame, env);
    const text = this.given.services.inText(filledText(s.run, scope));
    const shell = filledText(s.shell ?? frame.defaults.shell, scope);
    const folder = join(this.workspace, filledText(s["working-directory"] ?? frame.defaults["working-directory"], scope).replace(this.workspace, ""));
    const shells = system.places.stepShells();
    if (/^(pwsh|powershell|cmd)\b/.test(shell) && !(shell in shells && (shell !== "pwsh" || find("pwsh")))) return { ok: true, notHere: shell === "pwsh" && "powershell" in shells ? "It needs PowerShell 7, which is not on this computer. Install it, then run it again." : "It is written for Windows." };
    if (!existsSync(folder)) return { ok: false, note: `The folder “${relative(this.workspace, folder)}” is not there. Is the code checked out before this step?` };
    const file = join(this.temp, `${randomUUID()}${shell === "python" ? ".py" : shell === "pwsh" || shell === "powershell" ? ".ps1" : shell === "cmd" ? ".cmd" : ".sh"}`);
    // cmd reads its lines by CR LF.
    writeFileSync(file, `${shell === "cmd" ? text.replace(/\r?\n/g, "\r\n") : text}\n`, { mode: 0o755 });
    const lines = text.split("\n");
    for (const l of lines.slice(0, MAX_SHOWN)) this.line("command", l);
    if (lines.length > MAX_SHOWN) this.line("command", `… (${lines.length - MAX_SHOWN} more lines)`);
    const [command, ...args] = (shells[shell] ?? (shell.includes("{0}") ? shell : `${shell} {0}`)).split(/\s+/).map((a) => a.replace("{0}", file));
    return this.withFiles(env, (all) => this.exec(command!, args, { cwd: folder, env: all }));
  }

  private async action(s: Fields, frame: Frame, env: Record<string, string>): Promise<StepOut> {
    const scope = this.scope(frame, env);
    const uses = asText(s.uses);
    const given = Object.fromEntries(Object.entries(mapOf(s.with)).map(([k, v]) => [k.toLowerCase(), this.given.services.inText(filledText(v, scope))]));
    if (!uses.startsWith("./")) {
      const name = uses.split("@")[0]!.toLowerCase();
      const own = ACTIONS[name];
      if (own) return own(this, given, env);
      const why = whyNot(name);
      this.line("notice", `${why} This step was left out.`);
      return { ok: true, notHere: why };
    }
    const folder = join(this.workspace, uses);
    const own = realPath(folder);
    const file = ["action.yml", "action.yaml"].map((f) => join(own, f)).find((f) => existsSync(f) && realPath(f).startsWith(realPath(this.workspace) + sep));
    if (!file) return { ok: false, note: `There is no action in “${uses}”. Is the code checked out before this step?` };
    const about = mapOf(readYaml(readFileSync(file, "utf8")) as Value);
    const runs = mapOf(about.runs);
    const inputs = { ...Object.fromEntries(Object.entries(mapOf(about.inputs)).map(([k, v]) => [k.toLowerCase(), filledText(mapOf(v).default, scope)])), ...given };
    if (runs.using === "composite") {
      const inner: Frame = { steps: {}, inputs, env: { ...env }, failed: false, defaults: {}, action: folder };
      let left = false;
      for (const part of listOf(runs.steps).map(mapOf)) {
        if (this.current.aborted) return { ok: false };
        const name = nameOf(part, this.scope(inner));
        this.line("group", name);
        const out = await this.one(part, inner);
        if (out && !out.ok) this.line("error", out.note ?? "It failed.");
        this.line("end", "");
        left ||= out?.notHere !== undefined;
      }
      const outputs = Object.fromEntries(Object.entries(mapOf(about.outputs)).map(([k, v]) => [k, filledText(mapOf(v).value, this.scope(inner))]));
      return { ok: !inner.failed, outputs, ...(left && !inner.failed ? { notHere: "A part of it can’t run here; the rest did." } : {}) };
    }
    if (/^node/.test(asText(runs.using))) {
      const vars = { ...env, GITHUB_ACTION_PATH: folder, ...Object.fromEntries(Object.entries(inputs).map(([k, v]) => [`INPUT_${k.replaceAll(" ", "_").toUpperCase()}`, v])) };
      const start = (script: Value, more: Record<string, string> = {}) => this.withFiles({ ...vars, ...more }, (all) => this.exec("node", [join(own, asText(script))], { env: all }));
      if (runs.pre) await start(runs.pre);
      const out = await start(runs.main ?? null);
      const state = Object.fromEntries(Object.entries(out.state).map(([k, v]) => [`STATE_${k}`, v]));
      if (runs.post) this.after.push({ step: this.step, run: () => start(runs.post!, state) });
      return out;
    }
    return { ok: true, notHere: "It needs a container of its own." };
  }
}

const OS = system.name;
const ARCH = process.arch === "arm64" ? "ARM64" : "X64";

export function wordsOf(err: unknown): string {
  if (err instanceof ExprError || err instanceof WorkflowError || err instanceof AppError) return err.message;
  console.error("a workflow broke off", err);
  return "Something went wrong in Z7 Code itself. Run it again.";
}

function nameOf(s: Fields, scope?: Scope): string {
  let name = asText(s.name);
  if (name !== "" && scope) {
    try {
      name = filledText(name, scope);
    } catch {
      // shown as it stands there
    }
  }
  return name || (s.uses === undefined ? (asText(s.run).trim().split("\n")[0] ?? "").slice(0, 120) : asText(s.uses).split("@")[0]!) || "Step";
}

const plain = (text: string) => text.replaceAll("%0D", "\r").replaceAll("%0A", "\n").replaceAll("%25", "%");

/** Written by a program of the workflow: a link in its place is not followed. */
function small(path: string): string {
  try {
    const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const about = fstatSync(file);
      return about.isFile() && about.size <= MAX_FILE ? readFileSync(file, "utf8") : "";
    } finally {
      closeSync(file);
    }
  } catch {
    return "";
  }
}

/** `name=value`, or `name<<END` with lines up to END. */
export function pairs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const long = /^([^=]+?)<<(.+)$/.exec(lines[i]!);
    if (long) {
      const value: string[] = [];
      for (i += 1; i < lines.length && lines[i] !== long[2]; i++) value.push(lines[i]!);
      out[long[1]!] = value.join("\n");
    } else {
      const at = lines[i]!.indexOf("=");
      if (at > 0) out[lines[i]!.slice(0, at)] = lines[i]!.slice(at + 1);
    }
  }
  return out;
}
