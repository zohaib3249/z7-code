import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { MAIN_ACCOUNT } from "../../../../shared/accounts.ts";
import { bareModel, type ModelOption, modelId, type ProviderId, providerOf, PROVIDERS, whoAnswers } from "../../../../shared/providers.ts";
import { gitDataOf } from "../../git/inner.ts";
import { AppError } from "../../lib/errors.ts";
import { type Fence, isLocked, lockProblem } from "../../lib/lock.ts";
import { hasProgram, withPath } from "../../lib/onWindows.ts";
import { realPath } from "../../lib/realPath.ts";
import { builtInCheck } from "../claude/options.ts";
import { type AgentProcess, spawnFenced, worksFor } from "../claude/spawn.ts";
import type { ApiConnections } from "../api/connections.ts";
import { Door } from "../../tools/door.ts";
import { ProviderStartError } from "../errors.ts";
import { installCommand, withInstalled } from "../install.ts";
import type { Found } from "../programs.ts";
import type { Provider, ProviderSession, SessionOptions, ToolCheck } from "../types.ts";
import { acpFailure, AcpSession, AcpTalk } from "./acp.ts";
import { codexFailure, CodexSession, CodexTalk } from "./codex.ts";
import { otherEnv } from "./env.ts";
import type { Given } from "./ownTools.ts";
import { OTHER_PROGRAMS, type OtherId, type OtherProgram, type Place } from "./programs.ts";
import { NoAnswer, RpcError } from "./rpc.ts";
import type { GateDeps } from "./session.ts";
import { askOnScreen, onScreen } from "./cursorScreen.ts";
import { antigravityUsage, codexUsage, cursorUsage, grokUsage, noUsage, openCodeUsage, type ProgramUsage } from "./usage.ts";

/** How long the efforts of models are asked for: each one has to be picked for that. */
const EFFORTS_MS = 8_000;
const MOST_ASKED = 60;
const USAGE_MS = 30_000;
/** For looks: nothing is done for it. */
const NOTHING = {
  request: async () => {
    throw new RpcError(-32601, "Nothing is done here.");
  },
  notify: () => {},
};

export interface OthersDeps {
  dataDir: string;
  programs?: readonly OtherProgram[];
  check?: ToolCheck;
  /** The user lets chats work with it. Left out = with all. */
  isOn?: (id: OtherId) => boolean;
  /** Which account a chat uses; null = the usual one. Left out = the one of this computer. */
  accounts?: { of(threadId: string | null, id: OtherId): string; began(threadId: string, id: OtherId, account: string): void; ready(id: OtherId, account: string, closed: readonly string[]): Promise<void>; vars(id: OtherId, account: string): Record<string, string>; folder(id: OtherId, account: string): string | null; usual(id: OtherId): string };
  /** The user's own services for models. */
  api?: Pick<ApiConnections, "models" | "access" | "versionOf">;
  /** The app's own tools for a chat (`ownTools.ts`). Left out = none. */
  tools?: (opts: SessionOptions) => readonly Given[];
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** For tests. */
  helloMs?: number;
  asksWithinMs?: number;
  listsWithinMs?: number;
}

const WITHOUT_LOCK = "It only runs closed off from the rest of this computer, and Z7 Code was started without that protection. Start Z7 Code as usual to use it.";

/** Agent programs besides Claude Code: what is there, and chats with them. */
export class OtherPrograms implements Provider {
  readonly id = "opencode"; // one of them; the router picks
  private readonly deps: OthersDeps;
  private readonly programs: readonly OtherProgram[];
  private readonly door = new Door();

  constructor(deps: OthersDeps) {
    this.deps = deps;
    this.programs = (deps.programs ?? OTHER_PROGRAMS).map((p) => (p.signInAt ? { ...p, signIn: p.signInAt(this.place(p.id)) } : p));
  }

  ids(): OtherId[] {
    return this.programs.map((p) => p.id);
  }

  signIn(id: OtherId): string {
    return this.programOf(id).signIn;
  }

  signInStays(id: OtherId): boolean {
    return this.programOf(id).signInStays === true;
  }

  sessionKey({ threadId, model, mode, interactionMode, cwd, skills }: SessionOptions): string {
    const account = this.deps.accounts?.of(threadId, providerOf(model.model) as OtherId) ?? MAIN_ACCOUNT;
    return JSON.stringify([model, mode, interactionMode, cwd, skills ?? null, ...(account === MAIN_ACCOUNT ? [] : [account]), ...(providerOf(model.model) === "api" ? [this.deps.api?.versionOf(bareModel(model.model))] : [])]);
  }

  async openSession(opts: SessionOptions, signal?: AbortSignal): Promise<ProviderSession> {
    const program = this.programOf(providerOf(opts.model.model));
    const name = whoAnswers(opts.model.model);
    if (this.deps.isOn?.(program.id) === false) throw new ProviderStartError({ kind: "startup", message: `${name} is switched off. Turn it on in Settings, under Providers, or pick another model for this chat.` });
    const place = await this.placeFor(program, opts.threadId);
    const tmp = join(tmpdir(), "z7-code", opts.threadId.slice(0, 13));
    let proc: AgentProcess | undefined;
    let onAbort: (() => void) | undefined;
    try {
      signal?.throwIfAborted();
      const agent = opts.skills?.agent ?? null;
      const mayChange = opts.interactionMode !== "plan" && (agent === null || agent.uses.includes("change"));
      const reach = reachOf(opts.cwd, { mayChange, tmp, reads: opts.skills?.readFolders ?? [], scripts: opts.skills?.scripts, also: opts.skills?.workFolders });
      if (program.id === "api" && this.deps.api) place.api = await this.deps.api.access(bareModel(opts.model.model));
      proc = this.start(program, place, tmp, opts.cwd, reach, opts);
      const deps: GateDeps = {
        name,
        check: this.deps.check ?? builtInCheck,
        reach,
        asks: program.asks,
        instructions: [program.id === "api" ? whoItIs(PROVIDERS.opencode, name) : whoItIs(name, bareModel(opts.model.model)), howItIs(opts.interactionMode === "plan", mayChange, opts.skills?.free, opts.as !== undefined ? "started" : (agent?.helpers.length ?? 0) > 0 && program.shows && this.deps.tools ? "starts" : "alone", (opts.skills?.workFolders?.length ?? 0) > 0), opts.skills?.instructions ?? ""].filter(Boolean).join("\n\n"),
        ...(program.shows && this.deps.tools ? { tools: { door: this.door, given: this.deps.tools(opts), shows: program.shows, listsLate: program.listsLate === true, ...(this.deps.listsWithinMs === undefined ? {} : { listsWithinMs: this.deps.listsWithinMs }) } } : {}),
        ...(this.deps.asksWithinMs === undefined ? {} : { asksWithinMs: this.deps.asksWithinMs }),
      };
      const key = this.sessionKey(opts);
      const session = program.speaks === "acp" ? new AcpSession(program, opts, key, proc, deps) : new CodexSession(program, opts, key, proc, deps);
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error("the start was called off"));
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      await Promise.race([session.begin(bareModel(opts.model.model)), aborted]);
      return session;
    } catch (err) {
      proc?.kill();
      await proc?.exited;
      if (err instanceof ProviderStartError) throw err;
      if (err instanceof AppError) throw new ProviderStartError({ kind: "startup", message: err.message }, { cause: err });
      if (!signal?.aborted) console.error(`${name} did not start for chat ${opts.threadId}`, err, proc?.stderrTail());
      const failure = (program.speaks === "acp" ? acpFailure : codexFailure)(program, name, err, proc?.stderrTail() ?? "");
      throw new ProviderStartError(failure, { cause: err });
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }

  /** Starts it in an empty folder and asks what it has. Nothing is sent to a model. */
  async look(id: OtherId): Promise<Found> {
    const program = this.programOf(id);
    const name = PROVIDERS[id];
    const none = { version: null, models: [] };
    const missing = { ...none, state: "missing" as const, says: null, command: installCommand(id) };
    if (!this.isHere(program)) return missing;
    if (!isLocked()) return { ...none, state: "broken", says: WITHOUT_LOCK, command: null };
    const problem = lockProblem(name, true);
    if (problem !== null) return { ...none, state: "broken", says: problem, command: null };
    if (id === "api") {
      const models = this.deps.api?.models() ?? [];
      return models.length > 0 ? { ...none, state: "ready", says: null, command: null, models } : { ...none, state: "broken", says: "Add a service for models or turn one on.", command: null };
    }
    const place = await this.placeFor(program, null);
    const cwd = join(place.own, "empty");
    mkdirSync(cwd, { recursive: true });
    const tmp = join(tmpdir(), "z7-code", id);
    let proc: AgentProcess | undefined;
    let version: string | null = null;
    try {
      proc = this.start(program, place, tmp, cwd, reachOf(cwd, { mayChange: false, tmp, reads: [] }));
      let models: ModelOption[];
      if (program.speaks === "acp") {
        const talk = new AcpTalk(proc, NOTHING);
        await talk.hello(this.deps.helloMs);
        ({ version } = talk);
        if (program.authMethod !== undefined) await talk.signedInWith(program.authMethod, this.deps.helloMs);
        await talk.begin(cwd);
        models = await withEfforts(talk, id);
      } else {
        const talk = new CodexTalk(proc, NOTHING);
        await talk.hello(this.deps.helloMs);
        ({ version } = talk);
        if (!(await talk.isSignedIn())) return { ...none, version, state: "signed-out", says: null, command: program.signIn };
        models = (await talk.models()).map((m) => ({ id: modelId(id, m.model ?? m.id), label: m.displayName ?? m.id, provider: id, efforts: (m.supportedReasoningEfforts ?? []).map((e) => e.reasoningEffort) }));
      }
      if (models.length === 0) return { ...none, version, state: "broken", says: `${name} named no models. Sign in again, then press Check again.`, command: program.signIn };
      const says = program.says?.(models) ?? null;
      return { state: "ready", says, command: says === null ? null : program.signIn, version, models };
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      const refused = program.refused?.(why) ?? null;
      if (refused !== null) return { ...none, version, state: "broken", says: refused, command: program.signIn };
      if ((err instanceof RpcError && (err.code === -32000 || /auth|sign.?in|log.?in|no browser is available/i.test(why))) || (err instanceof NoAnswer && program.quietWithoutSignIn)) return { ...none, version, state: "signed-out", says: null, command: program.signIn };
      console.error(`${name} could not be asked what it has`, err, proc?.stderrTail());
      return { ...none, version, state: "broken", says: `${name} is here but did not answer. Bring it up to date or sign in again, then press Check again.`, command: program.signIn };
    } finally {
      await proc?.rememberChildren();
      proc?.kill();
      await proc?.exited;
    }
  }

  /** How much of its plan is used, when the program itself tells. Nothing is sent to a model. Rejects when it gave no usable answer. */
  async usage(id: OtherId, account?: string): Promise<ProgramUsage> {
    const program = this.programOf(id);
    const name = PROVIDERS[id];
    if (id === "api") return noUsage("Each service shows on its own page what you used.");
    if (id === "gemini") return noUsage("Gemini doesn’t tell other apps how much is used. Look in its own app.");
    if (!this.isHere(program)) return noUsage(`${name} is not on this computer.`);
    const place = await this.placeFor(program, null, account);
    const cwd = join(place.own, "empty");
    mkdirSync(cwd, { recursive: true });
    const tmp = join(tmpdir(), "z7-code", `${id}-usage`);
    const reach = reachOf(cwd, { mayChange: false, tmp, reads: [] });
    let proc: AgentProcess | undefined;
    const stop = async () => {
      await proc?.rememberChildren();
      proc?.kill();
      await proc?.exited;
    };
    /** What a command of it prints. */
    const printed = async (args: string[], env: NodeJS.ProcessEnv = {}): Promise<string> => {
      await stop();
      proc = this.start({ ...program, args: () => args, env: (p) => ({ ...program.env(p), ...env }) }, place, tmp, cwd, reach);
      const { child } = proc;
      child.stdin?.end();
      let out = "";
      child.stdout?.on("data", (d: Buffer) => (out = (out + d.toString()).slice(-256_000)));
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([proc.exited, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("no answer in time")), USAGE_MS)))]).finally(() => clearTimeout(timer));
      return out;
    };
    try {
      let said: ProgramUsage | null = null;
      if (id === "codex") {
        proc = this.start(program, place, tmp, cwd, reach);
        const talk = new CodexTalk(proc, NOTHING);
        await talk.hello(this.deps.helloMs);
        return (await talk.isSignedIn()) ? codexUsage(await talk.limits()) : noUsage("Sign in to Codex to see its limits.");
      } else if (id === "grok") said = grokUsage(await printed(["usage", "--json"]));
      // A server of its own for one question, so none stays running.
      else if (id === "opencode") said = openCodeUsage(await printed(["--standalone", "api", "GET", "/api/experimental/usage/limits"]));
      else if (id === "cursor") {
        // Older ones would send the word "usage" to a model.
        if (/^\s+usage\s/m.test(await printed(["--help"]))) said = grokUsage(await printed(["usage", "--json"]));
        else {
          await stop();
          const screen = onScreen(program.command);
          proc = this.start({ ...program, command: screen.command, args: () => screen.args, env: (p) => ({ ...program.env(p), TERM: "xterm-256color" }) }, place, tmp, cwd, reach);
          said = cursorUsage(await askOnScreen(proc.child, proc.exited, USAGE_MS));
        }
      } else {
        // Its other command looks for the sign-in in another place of its home, so that place leads to where chats keep it.
        const home = join(place.own, "usage-home");
        const at = join(home, ".gemini", "antigravity-cli");
        if (!existsSync(at)) {
          mkdirSync(dirname(at), { recursive: true });
          symlinkSync(join(place.own, "home", "antigravity-acp"), at);
        }
        said = antigravityUsage(await printed(["--log-file", join(tmp, "usage.log"), "usage", "--json"], { GEMINI_HOME: undefined, HOME: home }));
      }
      if (said !== null) return said;
      const why = proc?.stderrTail() ?? "";
      if (/(sign|log)(ged)? ?in|unauthenticated/i.test(why)) return noUsage(`Sign in to ${name} to see its limits.`);
      if (/unexpected argument|unknown (command|option)|unrecognized/i.test(why)) return noUsage(`This ${name} is too old to tell its limits. Bring it up to date.`);
      throw new Error(`no usable answer: ${why.slice(-300)}`);
    } finally {
      await stop();
    }
  }

  private start(program: OtherProgram, place: Place, tmp: string, cwd: string, reach: Fence, opts?: SessionOptions): AgentProcess {
    if (!isLocked()) throw new AppError("conflict", `${PROVIDERS[program.id]} was not started. ${WITHOUT_LOCK}`);
    mkdirSync(tmp, { recursive: true });
    mkdirSync(place.own, { recursive: true });
    // At its first start it could not make them itself: what is above is closed.
    for (const f of program.keeps(place)) mkdirSync(f, { recursive: true });
    const files = program.files?.(place) ?? {};
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text, text.startsWith("#!") ? { mode: 0o700 } : {});
    }
    const closed = opts?.skills?.closed;
    const fence: Fence = {
      writes: [...reach.writes, place.own, ...program.keeps(place), ...(place.account ? [place.account.folder] : [])],
      but: [...reach.but, ...(program.but?.(place) ?? []), ...(program.writesFiles ? [] : Object.keys(files))],
      reads: reach.reads,
      ...(opts?.skills?.free === undefined ? {} : { secrets: true }),
      ...(program.needs === undefined ? {} : { needs: program.needs }),
    };
    const started = spawnFenced(PROVIDERS[program.id], { command: program.command, args: program.args(place), cwd, env: otherEnv(program, place, this.deps.env ?? process.env, tmp) }, fence, closed && { roots: [cwd, ...closed.roots], rules: closed.rules, ...(closed.free && opts?.interactionMode !== "plan" ? { free: true } : {}) });
    worksFor(started.pid, opts?.threadId);
    return started;
  }

  private place(id: ProviderId): Place {
    return { home: this.deps.home ?? homedir(), own: join(this.deps.dataDir, "programs", id) };
  }

  /** With the account's own folder, made ready for it. */
  private async placeFor(program: OtherProgram, threadId: string | null, account?: string): Promise<Place> {
    const { accounts } = this.deps;
    const place = this.place(program.id);
    if (!accounts) return place;
    const id = account ?? accounts.of(threadId, program.id);
    if (threadId !== null) accounts.began(threadId, program.id, id);
    const usual = accounts.usual(program.id);
    await accounts.ready(program.id, id, (program.but?.(place) ?? []).filter((p) => dirname(p) === usual).map((p) => basename(p)));
    const folder = accounts.folder(program.id, id);
    return folder === null ? place : { ...place, account: { folder, vars: accounts.vars(program.id, id), usual } };
  }

  private programOf(id: ProviderId): OtherProgram {
    const found = this.programs.find((p) => p.id === id);
    if (!found) throw new AppError("conflict", `${PROVIDERS[id]} can't be used here. Pick another model for this chat.`);
    return found;
  }

  private isHere({ command }: OtherProgram): boolean {
    if (command.includes("/")) return existsSync(command);
    const env = this.deps.env ?? process.env;
    return hasProgram(command, withPath(env, withInstalled(env, this.deps.home ?? homedir())));
  }
}

/** Where a chat may read and write. In a repo that is its folder and git's data for it, but not what git runs. */
export function reachOf(cwd: string, { mayChange, tmp, reads, scripts, also = [] }: { mayChange: boolean; tmp: string; reads: readonly string[]; scripts?: string | undefined; /** Other folders of the chat's list: like its own. */ also?: readonly string[] | undefined }): Fence {
  const folders = [cwd, ...also.filter((f) => existsSync(f))];
  const gits = folders.flatMap((f) => (existsSync(join(f, ".git")) ? [gitDataOf(f)] : []));
  const writes = [realPath(tmp), ...(scripts === undefined ? [] : [scripts]), ...(mayChange ? [...folders, ...gits] : [])];
  return { writes, but: gits.flatMap((git) => ["hooks", "config", "config.worktree"].map((f) => join(git, f))), reads: [...folders, ...gits, ...reads] };
}

async function withEfforts(talk: AcpTalk, id: OtherId): Promise<ModelOption[]> {
  const { models, efforts: now } = talk.now();
  const until = Date.now() + EFFORTS_MS;
  const out: ModelOption[] = [];
  // Which efforts there are is only said of the one that is picked.
  let asks = now.length > 0 || talk.differs;
  for (const [i, m] of models.entries()) {
    let efforts: string[] = [];
    if (asks && i < MOST_ASKED && Date.now() < until) {
      try {
        await talk.setModel(m.id);
        ({ efforts } = talk.now());
      } catch {
        asks = false;
      }
    }
    out.push({ id: modelId(id, m.id), label: m.label, provider: id, efforts });
  }
  return out;
}

/** What is written for agents talks of Claude in places, and a model then takes itself for it. */
const whoItIs = (name: string, model: string) => `# Who you are\nYou are the model "${model}", and the program ${name} runs you. You are not Claude: when somebody asks who you are, say this. Earlier answers in this chat may be from another model.`;

/** What it can't know: it is held by the app, and by what. */
const howItIs = (looks: boolean, mayChange: boolean, free: "secrets" | "all" | undefined, who: "alone" | "starts" | "started", others = false) =>
  [
    "# Where you are",
    "You run inside Z7 Code, an app where the user reads along. " + (free === "all" ? "The user lets agents do everything: nothing is asked about or refused, and you reach the whole computer. Think before what can't be undone, and do only what the task needs. Only the data and the ports of Z7 Code itself stay closed." : "Every tool call is checked first, and some wait for the user's OK."),
    looks ? "In this chat you only look: no file, no commit and nothing else is changed. Commands that could change something are refused, scripts too." : "",
    free === "all" ? "" : `You only reach the chat's folder${others ? " and the other folders on its list" : ""}${mayChange ? "" : " (to read)"} and $TMPDIR; put notes and scratch files there. "Operation not permitted" means that something is closed on purpose. Don't look for a way around it: say what the user should do.`,
    free === "all" ? "" : "Pushing, fetching, pull requests, ssh and docker are not possible from here; the user does that in the app.",
    "Never put passwords or keys in your answer.",
    who === "started" ? "" : `${who === "alone" ? "You work alone: there are no helpers. " : ""}When something is only for the user to decide, ask in your answer and end it.`,
  ]
    .filter(Boolean)
    .join("\n");
