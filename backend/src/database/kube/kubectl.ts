import type { ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { exec, type ExecResult } from "../../lib/exec.ts";
import { locked, lockProblem } from "../../lib/lock.ts";
import { spawnProgram } from "../../lib/onWindows.ts";
import { killTrees, signalGroup } from "../../lib/processTree.ts";
import { system } from "../../system/index.ts";
import { KubeError, problemOf, signIn, slow, stopped, WAITS } from "./problems.ts";

/** The cluster is always named, so the one the user has chosen in a terminal plays no part and is never switched. */
export interface Place {
  context: string;
  namespace?: string;
}

const GET_MS = 25_000;
/** Many pods in one namespace are many megabytes. */
const MAX_BYTES = 128 * 1024 * 1024;
const LET_END_MS = 1_500;

/** Long-running ones, so none outlives this server. */
const live = new Set<number>();
process.on("exit", () => {
  if (live.size > 0) killTrees([...live]);
});

/** Runs kubectl with a list of arguments, never through a shell. */
export class Kubectl {
  private readonly program: string;
  private readonly given: NodeJS.ProcessEnv | undefined;
  private found: Promise<NodeJS.ProcessEnv> | undefined;
  private newest: Promise<string> | undefined;
  private readonly over = new AbortController();
  private readonly running = new Set<Running>();

  /** Settings of the app beside the user's own (servers/clusters.ts). */
  private readonly more: string | undefined;

  constructor({ program = "kubectl", env, more }: { program?: string | undefined; env?: NodeJS.ProcessEnv; more?: string } = {}) {
    this.program = program;
    this.given = env;
    this.more = more;
  }

  /** Runs to its end. A failing one is a result; not found, too slow and stopped are thrown. */
  async run(args: readonly string[], place: Place | null, { signal, timeoutMs = GET_MS, input, open = [] }: { signal?: AbortSignal; timeoutMs?: number; input?: string; /** A folder of the app it may write in. */ open?: string[] } = {}): Promise<ExecResult> {
    const stop = signal === undefined ? this.over.signal : AbortSignal.any([signal, this.over.signal]);
    const env = await this.env();
    if (stop.aborted) throw stopped();
    // It would wait for a browser that doesn't open, until the time is up.
    const waits = new AbortController();
    let said = "";
    const onStderr = (text: string) => {
      said = (said + text).slice(-4_096);
      if (place !== null && WAITS.test(said)) waits.abort();
    };
    const r = await exec(...behind(await this.which(env), [...flags(place), ...args], env, [...this.opened(), ...open]), { env, signal: AbortSignal.any([stop, waits.signal]), timeoutMs, maxBytes: MAX_BYTES, apart: true, onStderr, ...(input !== undefined && { input }) });
    if (stop.aborted) throw stopped();
    if (waits.signal.aborted) throw await this.signIn(place!, signal);
    if (r.missing) throw missing();
    if (r.timedOut) throw slow(place?.context ?? "");
    if (r.code === null) throw new KubeError("other", "There is too much in this namespace to read it all at once. Choose another namespace.");
    return r;
  }

  /** The same, and a failing one is thrown in plain words. */
  async ask(args: readonly string[], place: Place, signal?: AbortSignal): Promise<string> {
    const r = await this.run(args, place, { signal });
    if (r.code !== 0) {
      const problem = problemOf(r.stderr, place);
      throw problem.why === "signin" ? await this.signIn(place, signal) : problem;
    }
    return r.stdout;
  }
  /** Only the program and its profile are read from the settings, nothing of what they hold in secret. */
  private async signIn({ context }: Place, signal?: AbortSignal): Promise<KubeError> {
    const exec = "{.users[0].user.exec";
    const r = await this.run(["config", "view", "--minify", `--output=jsonpath=${exec}.command}{"\\n"}${exec}.env[?(@.name=="AWS_PROFILE")].value}{"\\n"}${exec}.args}`, `--context=${context}`], null, { signal, timeoutMs: 5_000 }).catch(() => null);
    if (r === null || r.code !== 0) return signIn(context);
    const [program = "", profile = "", args = ""] = r.stdout.split("\n");
    const given = /--profile(?:=|"\s*,\s*"|\s+)([^"\s\]]+)/.exec(args)?.[1];
    return signIn(context, { program, profile: given ?? (profile.trim() || (await this.env()).AWS_PROFILE || null), args });
  }

  async get<T>(args: readonly string[], place: Place, signal?: AbortSignal): Promise<T> {
    return JSON.parse(await this.ask(["get", "--request-timeout=20s", ...args, "--output=json"], place, signal)) as T;
  }

  /** For one that runs in a terminal of the page. */
  async line(args: readonly string[], place: Place): Promise<{ command: string; args: string[]; env: NodeJS.ProcessEnv }> {
    const env = await this.env();
    const [command, all] = behind(await this.which(env), [...flags(place), ...args], env, this.opened());
    return { command, args: all, env };
  }

  /** One that runs until it is ended. */
  async start(args: readonly string[], place: Place): Promise<Running> {
    const env = await this.env();
    if (this.over.signal.aborted) throw stopped();
    const [command, words] = behind(await this.which(env), [...flags(place), ...args], env, this.opened());
    const child = spawnProgram(command, words, { env, stdio: ["pipe", "pipe", "pipe"], detached: true, windowsHide: true });
    const running = new Running(child);
    this.running.add(running);
    void running.gone.then(() => this.running.delete(running));
    return running;
  }

  async close(): Promise<void> {
    this.over.abort();
    await Promise.all([...this.running].map((r) => r.end()));
  }

  /** Of several with this name the newest: an old one, first in the search path, can't sign in to a cluster of today. */
  private which(env: NodeJS.ProcessEnv): Promise<string> {
    return (this.newest ??= newestOf(this.program, env));
  }

  /** Also for the program of AWS, which finds its settings the same way. */
  environment(): Promise<NodeJS.ProcessEnv> {
    return (this.found ??= this.given === undefined ? usersEnv() : Promise.resolve(this.given));
  }
  /** Agents can't read what is in the folder of the app; kubectl has to. */
  private opened(): string[] {
    return this.more !== undefined && existsSync(this.more) ? [dirname(this.more)] : [];
  }
  private async env(): Promise<NodeJS.ProcessEnv> {
    const env = await this.environment();
    if (this.more === undefined || !existsSync(this.more)) return env;
    return { ...env, KUBECONFIG: `${env.KUBECONFIG || join(homedir(), ".kube/config")}${delimiter}${this.more}` };
  }
}

async function newestOf(program: string, env: NodeJS.ProcessEnv): Promise<string> {
  // With the user's own PATH the first one in it is taken, as a terminal would.
  if (program.includes("/") || system.tools.ownPath) return program;
  const real = new Map<string, string>();
  for (const folder of (env.PATH ?? "").split(":").filter((f) => f.startsWith("/"))) {
    try {
      const file = join(folder, program);
      accessSync(file, constants.X_OK);
      const of = realpathSync(file);
      if (!real.has(of)) real.set(of, file);
    } catch {
      // not in this folder
    }
  }
  if (real.size < 2) return program;
  const all = await Promise.all([...real.values()].map(async (file) => {
    const { stdout } = await exec(...behind(file, ["version", "--client", "--output=json"], env), { env, timeoutMs: 5_000, apart: true });
    const [, major = "0", minor = "0"] = /"gitVersion":\s*"v(\d+)\.(\d+)/.exec(stdout) ?? [];
    return { file, age: Number(major) * 1_000 + Number(minor) };
  }));
  return all.sort((a, b) => b.age - a.age)[0]!.file;
}

/** A kubectl that runs on, in a group of its own with the sign-in program it may have started. */
export class Running {
  readonly child: ChildProcess;
  /** All its output was read too. */
  readonly gone: Promise<void>;
  /** The last of what it complained about; never for the user or a log. */
  said = "";
  missing = false;

  constructor(child: ChildProcess) {
    this.child = child;
    const pid = child.pid;
    if (pid !== undefined) live.add(pid);
    child.stdin!.on("error", () => {});
    child.stdout!.on("error", () => {});
    child.stderr!.setEncoding("utf8").on("data", (text: string) => (this.said = (this.said + text).slice(-4_096)));
    this.gone = new Promise((resolve) => {
      child.on("error", (e: NodeJS.ErrnoException) => {
        if (pid !== undefined) return;
        this.missing = e.code === "ENOENT";
        resolve();
      });
      child.once("exit", () => {
        this.kill("SIGKILL");
        if (pid !== undefined) live.delete(pid);
      });
      child.once("close", () => resolve());
    });
  }

  /** Politely first: with its input closed, what it started in the pod ends too. */
  async end(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null || this.child.pid === undefined) return this.gone;
    this.child.stdin!.end();
    // Nobody may read what is still coming, and it must not wait for that.
    if (this.child.stdout!.listenerCount("data") === 0) this.child.stdout!.resume();
    const timer = setTimeout(() => this.kill("SIGKILL"), LET_END_MS);
    await this.gone;
    clearTimeout(timer);
  }

  kill(signal: NodeJS.Signals): void {
    if (this.child.pid === undefined) return;
    signalGroup(this.child.pid, signal);
  }

  problem(place: Place): KubeError {
    return this.missing ? missing() : problemOf(this.said, place);
  }
}

/**
 * The user's Kubernetes settings name programs that sign in, and an agent can write there: behind the lock such a program
 * gets no further than the agent itself. Without a working lock no agent runs either.
 */
const behind = (program: string, args: string[], env: NodeJS.ProcessEnv, open: string[] = []): [string, string[]] => (lockProblem("kubectl") === null ? locked(program, args, { env, open }) : [program, args]);
const missing = () => new KubeError("missing", "The program kubectl was not found on this computer. Install it, start Z7 Code again, then try again.");
const flags = (place: Place | null) => (place === null ? [] : [`--context=${place.context}`, ...(place.namespace === undefined ? [] : [`--namespace=${place.namespace}`])]);

const MARK = "z7-env-starts";
/** What kubectl and the sign-in programs of AWS, Google and Azure look at. */
const WANTED = /^(KUBECONFIG|AWS_\w+|CLOUDSDK_\w+|GOOGLE_\w+|AZURE_\w+|USE_GKE_\w+|https?_proxy|no_proxy|HTTPS?_PROXY|NO_PROXY|SSL_CERT_\w+)$/;

/**
 * Started from the Dock or at login, this app does not have what the user's terminal has: where programs are, and which
 * Kubernetes and AWS settings count. So the user's shell is asked once.
 */
export async function usersEnv(own: NodeJS.ProcessEnv = process.env): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...own };
  // Windows has no login shell to ask, and its PATH is the user's own already.
  if (system.tools.ownPath) return { ...env, LC_ALL: "en_US.UTF-8", KUBERC: "off" };
  let path = own.PATH ?? "";
  if (own.TERM === undefined && own.SHELL?.startsWith("/")) {
    const { stdout } = await exec(own.SHELL, ["-ilc", `printf %s ${MARK}; /usr/bin/env -0`], { env: own, apart: true, timeoutMs: 6_000 });
    for (const line of (stdout.split(MARK)[1] ?? "").split("\0")) {
      const at = line.indexOf("=");
      const name = line.slice(0, at);
      if (name === "PATH") path = `${line.slice(at + 1)}:${path}`;
      else if (WANTED.test(name)) env[name] ??= line.slice(at + 1);
    }
  }
  const usual = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local/bin"), join(homedir(), "google-cloud-sdk/bin"), "/opt/homebrew/share/google-cloud-sdk/bin", join(homedir(), ".rd/bin"), join(homedir(), ".krew/bin"), "/usr/bin", "/bin"];
  env.PATH = [...new Set([...path.split(":").filter((p) => p.startsWith("/")), ...usual])].join(":");
  // Its messages are read by `problemOf`, and the user's own defaults for kubectl could change what a command does.
  env.LC_ALL = "en_US.UTF-8";
  env.KUBERC = "off";
  return env;
}
