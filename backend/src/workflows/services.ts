import { randomBytes } from "node:crypto";
import { connect, createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import type { ExecResult } from "../lib/exec.ts";
import { DATABASE_PORTS, SERVER_PORTS } from "../lib/databasePorts.ts";
import { isAppPort } from "../lib/lock.ts";
import { asText, filled, type Scope } from "./expr.ts";
import { listOf, type Map as Fields, mapOf, WorkflowError } from "./read.ts";

// What a job wants beside it (`services:`): a database and the like of its own, new and empty, from Docker, gone afterwards.
// The user's own databases often have the very ports that are named in a workflow: no job ever gets to those.

export interface Service {
  name: string;
  image: string;
  env: Record<string, string>;
  /** `here` null = any free one. */
  ports: { inside: number; here: number | null; udp: boolean }[];
  options: string;
  command: string[];
  entrypoint: string;
  /** Folders of this computer it wants. It gets none. */
  folders: boolean;
}

/** Docker of this computer, as far as a workflow needs it. */
export interface Containers {
  /** `elsewhere` = the one that is set up here works on another computer. */
  state(): Promise<"on" | "off" | "missing" | "elsewhere">;
  /** None of the words is read by a shell. */
  plain(args: readonly string[], o: { timeoutMs: number; signal?: AbortSignal }): Promise<ExecResult>;
}
/** Every container has it, with the id of its run: none is left behind. */
const LABEL = "z7-code.workflow";

export function servicesOf(job: Fields, scope: Scope): Service[] {
  return Object.entries(mapOf(job.services)).flatMap(([name, given]) => {
    const s = mapOf(filled(given, scope));
    const image = (typeof given === "string" ? asText(filled(given, scope)) : asText(s.image)).trim();
    // As on GitHub: without an image it is left out.
    if (image === "") return [];
    if (!IMAGE.test(image)) throw new WorkflowError(`“${image}” is no name of an image.`);
    return [{
      name,
      image,
      env: Object.fromEntries(Object.entries(mapOf(s.env)).map(([k, v]) => [k, asText(v)])),
      ports: listOf(s.ports).flatMap((p) => portOf(asText(p))),
      options: asText(s.options),
      command: words(asText(s.command)),
      entrypoint: asText(s.entrypoint),
      folders: listOf(s.volumes).length > 0,
    }];
  });
}
const IMAGE = /^[\w][\w./:@-]*$/;
function portOf(text: string): Service["ports"] {
  const m = /^(?:(?:[\d.]+:)?(\d+):)?(\d+)(?:\/(tcp|udp))?$/.exec(text.trim());
  if (!m) throw new WorkflowError(`The port “${text}” of a service can’t be read.`);
  return [{ here: m[1] === undefined ? null : Number(m[1]), inside: Number(m[2]), udp: m[3] === "udp" }];
}

export interface NoService {
  why: string;
  /** What the user can do about it. */
  docker: "off" | "missing" | null;
}
/** Why a job can't have what it wants beside it; null = it can. */
export async function noServices(all: readonly { image: string }[], docker: Containers | undefined): Promise<NoService | null> {
  if (all.length === 0) return null;
  const wants = `It wants ${[...new Set(all.map((s) => s.image))].join(" and ")} beside it.`;
  const state = docker ? await docker.state().catch(() => "off" as const) : "missing";
  if (state === "on") return null;
  if (state === "off") return { why: `${wants} That comes from Docker, which is not running.`, docker: "off" };
  if (state === "elsewhere") return { why: `${wants} Docker here is set to another computer, and that one is left alone.`, docker: null };
  return { why: `${wants} For that this computer needs Docker: install Docker Desktop, then run it again.`, docker: "missing" };
}

const answers = (port: number, host: string) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ port, host });
    const end = (yes: boolean) => (socket.destroy(), resolve(yes));
    socket.setTimeout(1_000, () => end(false)).once("connect", () => end(true)).once("error", () => end(false));
  });
/** Somebody is there already. */
const isTaken = async (port: number): Promise<boolean> => (await Promise.all(["127.0.0.1", "::1"].map((h) => answers(port, h)))).some(Boolean);
/** The one the system gives, or `wanted`; null = that one can't be had. */
const open = (wanted: number, host = "127.0.0.1") =>
  new Promise<number | null>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(null));
    server.listen(wanted, host, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

/** Ports of jobs that run, as several want the same one. */
const held = new Set<number>();
const isClosed = (port: number) => held.has(port) || isAppPort(port) || DATABASE_PORTS.includes(port) || SERVER_PORTS.includes(port);
async function take(wanted: number | null): Promise<number> {
  // Held before it is looked at: another job may be looking too.
  if (wanted !== null && !isClosed(wanted)) {
    held.add(wanted);
    if (!(await isTaken(wanted)) && (await open(wanted)) !== null) return wanted;
    held.delete(wanted);
  }
  for (let i = 0; i < 50; i++) {
    const port = await open(0);
    if (port !== null && !isClosed(port)) return held.add(port), port;
  }
  throw new WorkflowError("No free port was found on this computer. Close some programs, then run it again.");
}

/** Where databases and the like usually are. */
const USUAL = [1433, 3306, 5432, 5672, 6379, 9042, 9092, 9200, 11211, 27017];
/** What the user has running there: a test would empty it. */
export async function ofTheUser(): Promise<number[]> {
  const taken = await Promise.all(USUAL.map(async (p) => !held.has(p) && (await isTaken(p))));
  return USUAL.filter((_, i) => taken[i]);
}

/** What the services need of the job. */
export interface Host {
  signal: AbortSignal;
  line(kind: "out" | "command" | "warning" | "notice", text: string): void;
}

/** The services of one job: `plan`, `begin`, and `end` whatever happened. */
export class Services {
  private readonly all: readonly Service[];
  private readonly docker: Containers | undefined;
  private readonly ports: { service: Service; inside: number; wanted: number | null; port: number; udp: boolean }[] = [];
  private readonly containers: { id: string; name: string }[] = [];

  private readonly run: string;

  constructor(all: readonly Service[], docker: Containers | undefined, run: string) {
    this.all = all;
    this.run = run;
    this.docker = docker;
  }

  get names(): string {
    return this.all.map((s) => s.name).join(" and ");
  }

  /** Picks the ports. Before the lock is made, as that closes those of others. */
  async plan(): Promise<void> {
    for (const s of this.all) {
      for (const p of s.ports) this.ports.push({ service: s, inside: p.inside, wanted: p.here, port: await take(p.here), udp: p.udp });
    }
  }

  /** Ports named in the workflow where somebody else is. */
  get moved(): ReadonlyMap<number, number> {
    return new Map(this.ports.flatMap((p) => (p.wanted === null || p.wanted === p.port ? [] : [[p.wanted, p.port] as const])));
  }

  /** The same text with the ports they really have. */
  inText(text: string): string {
    let out = text;
    for (const [was, is] of this.moved) out = out.replace(new RegExp(String.raw`(?<![\w.-])(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):${was}(?!\d)`, "gi"), `$1:${is}`);
    return out;
  }
  inEnv(env: Record<string, string>): Record<string, string> {
    if (this.moved.size === 0) return env;
    const usual = this.moved.get(5432);
    return { ...(usual === undefined ? {} : { PGPORT: String(usual) }), ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, /port/i.test(k) && this.moved.has(Number(v)) ? String(this.moved.get(Number(v))) : this.inText(v)])) };
  }
  /** `job.services` for the steps. */
  get context(): Fields {
    return Object.fromEntries(this.all.map((s) => [s.name, { id: this.containers.find((c) => c.name === s.name)?.id ?? "", network: "", ports: Object.fromEntries(this.ports.filter((p) => p.service === s).map((p) => [String(p.inside), String(p.port)])) }]));
  }

  async begin(host: Host): Promise<void> {
    const no = await noServices(this.all, this.docker);
    if (no) throw new WorkflowError(no.why);
    for (const s of this.all) {
      if (host.signal.aborted) return;
      if (s.folders) host.line("warning", `${s.name} asks for folders of this computer. It gets none.`);
      const ports = this.ports.filter((p) => p.service === s);
      await this.fromDocker(s, ports, host);
      for (const p of ports) host.line("out", `${s.name} is ready at localhost:${p.port}`);
    }
    for (const [was, is] of this.moved) host.line("notice", `Something else has the port ${was} on this computer, so it is ${is} here. That was changed in the addresses the workflow gives. Where ${was} stands in the code itself, the connection is refused, so nothing of yours is touched.`);
  }

  private async fromDocker(s: Service, ports: readonly { inside: number; port: number; udp: boolean }[], { line, signal }: Host): Promise<void> {
    const docker = this.docker!;
    const run = (args: readonly string[], timeoutMs = 60_000) => docker.plain(args, { timeoutMs, signal });
    const fail = (what: string, r: ExecResult) => {
      const why = r.stderr.trim().split("\n").at(-1) ?? "";
      if (why !== "") line("out", why);
      return new WorkflowError(`${what} What Docker said stands in the log.`);
    };
    if ((await run(["image", "inspect", "--format", "x", s.image])).code !== 0) {
      line("out", `Getting ${s.image} with Docker. The first time this takes a while.`);
      const got = await run(["pull", "--quiet", s.image], 20 * 60_000);
      if (signal.aborted) return;
      if (got.code !== 0) throw fail(`Docker could not get ${s.image}.`, got);
    }
    const { given, left } = safeOptions(s.options);
    if (left.length > 0) line("warning", `Left out for ${s.name}, as it would open this computer to it or is not known here: ${left.join(" ")}`);
    const id = `z7-workflow-${randomBytes(6).toString("hex")}`;
    // Known before it is made: Stop may come in between.
    this.containers.push({ id, name: s.name });
    // Not broken off by Stop: it would be made after it was cleared away.
    const made = await docker.plain([
      "run", "-d", "--name", id, "--label", `${LABEL}=${this.run}`, "--security-opt", "no-new-privileges",
      // By this name it would find the programs of this computer.
      "--add-host", "host.docker.internal:127.0.0.1",
      ...ports.flatMap((p) => ["-p", `127.0.0.1:${p.port}:${p.inside}${p.udp ? "/udp" : ""}`]),
      ...Object.entries(s.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
      ...given,
      ...(s.entrypoint === "" ? [] : ["--entrypoint", s.entrypoint]),
      "--", s.image, ...s.command,
    ], { timeoutMs: 120_000 });
    if (signal.aborted) return;
    if (made.code !== 0) throw fail(`${s.name} (${s.image}) did not start.`, made);
    line("out", `${s.name}: ${s.image} from Docker, only for this job.`);
    for (const until = Date.now() + 5 * 60_000; !signal.aborted; await wait(500)) {
      const [state, health] = (await run(["inspect", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}", id])).stdout.trim().split(" ");
      if (state === "running" && (!health || health === "healthy")) return;
      if (state !== "running" || health === "unhealthy" || Date.now() > until) {
        const log = await run(["logs", "--tail", "30", id]);
        for (const l of `${log.stdout}\n${log.stderr}`.split("\n")) if (l.trim() !== "") line("out", l);
        throw new WorkflowError(state === "running" ? `${s.name} (${s.image}) started, but was not ready in time.` : `${s.name} (${s.image}) ended right after its start.`);
      }
    }
  }

  async end(): Promise<void> {
    for (const p of this.ports) held.delete(p.port);
    if (this.containers.length > 0) await this.docker!.plain(["rm", "-f", "-v", ...this.containers.map((c) => c.id)], { timeoutMs: 60_000 }).catch((err: unknown) => console.error("containers of a workflow could not be removed", err));
  }
}

/** Those of runs that broke off with the app. */
export async function sweep(docker: Containers, runs: readonly string[]): Promise<void> {
  if (runs.length === 0 || (await docker.state()) !== "on") return;
  for (const run of runs) {
    const ids = (await docker.plain(["ps", "-aq", "--filter", `label=${LABEL}=${run}`], { timeoutMs: 30_000 })).stdout.split(/\s+/).filter((id) => /^[0-9a-f]{12,64}$/.test(id));
    if (ids.length > 0) await docker.plain(["rm", "-f", "-v", ...ids], { timeoutMs: 60_000 });
  }
}

/** The words of a line for the shell. */
export function words(line: string): string[] {
  return [...line.matchAll(/(?:[^\s"'\\]|\\[^]|"(?:[^"\\]|\\[^])*"|'[^']*')+/g)].map(([w]) => w.replace(/\\([^])|"((?:[^"\\]|\\[^])*)"|'([^']*)'/g, (_, one?: string, two?: string, raw?: string) => (one !== undefined ? (one === "\n" ? "" : one) : two !== undefined ? two.replace(/\\(["\\$`])/g, "$1") : raw!))).filter((w) => w !== "");
}
/** Whether it is well, and how much it may take. All else could lead out of the container. */
const SAFE = /^--(health-(cmd|interval|timeout|retries|start-period|start-interval)|no-healthcheck|shm-size|memory|cpus|tmpfs|ulimit|user|workdir|env|hostname|stop-timeout|init)$/;
const ALONE = /^--(no-healthcheck|init)$/;
const LONG: Record<string, string> = { "-e": "--env", "-m": "--memory", "-u": "--user", "-w": "--workdir", "-h": "--hostname" };
export function safeOptions(text: string): { given: string[]; left: string[] } {
  const [given, left]: [string[], string[]] = [[], []];
  const all = words(text);
  for (let i = 0; i < all.length; i++) {
    const [first, ...rest] = all[i]!.split("=");
    const name = LONG[first!] ?? first!;
    const own = rest.length > 0 || ALONE.test(name);
    // The value of one that is left out goes with it.
    const value = own ? rest.join("=") : all[i + 1] !== undefined && !all[i + 1]!.startsWith("-") ? all[++i]! : null;
    if (SAFE.test(name) && value !== null) given.push(ALONE.test(name) ? name : `${name}=${value}`);
    else left.push(name);
  }
  return { given, left };
}
