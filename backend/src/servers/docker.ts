import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, win32 } from "node:path";
import { DOCKER_HERE, type DockerContainer, type DockerDo, type DockerKind, type DockerLook, type ServerMethods, serverPlace } from "../../../shared/servers.ts";
import { AppError } from "../lib/errors.ts";
import { exec, type ExecResult } from "../lib/exec.ts";
import { envOf, findProgram, hasProgram, isWindows, spawnProgram, windowsBasics } from "../lib/onWindows.ts";
import type { Terminals } from "../workspace/terminals.ts";
import type { Commands } from "./commands.ts";
import type { Logs } from "./logs.ts";
import { masked, plainText } from "./mask.ts";
import { quoted } from "./names.ts";
import { aboutLine, asSelf, checkThing, CONTAINER_ABOUT, logsLine } from "./operate.ts";
import type { Master } from "./ssh.ts";

type Params<M extends keyof ServerMethods> = ServerMethods[M]["params"];
type Result<M extends keyof ServerMethods> = Promise<ServerMethods[M]["result"]>;
type Changed = { asks: "password" | "again" } | { asks: null; code: number | null; stdout: string; stderr: string; problem: string | null; lost: boolean };

/** Its own app, Homebrew and the usual places: an app opened from the Dock knows none of them. */
const HERE = ["/usr/local/bin", "/opt/homebrew/bin", join(homedir(), ".docker/bin"), "/Applications/Docker.app/Contents/Resources/bin", join(homedir(), ".orbstack/bin"), join(homedir(), ".rd/bin")];
const APPS = ["/Applications/Docker.app", "/Applications/OrbStack.app"];
const PROJECT_F = '{{.Label "com.docker.compose.project"}}';
/** Docker Desktop for Windows. There is no shell to go through: docker.exe is run with its arguments. */
const WIN_DOCKER = (env: NodeJS.ProcessEnv = process.env) => win32.join(envOf(env, "ProgramFiles") ?? "C:\\Program Files", "Docker", "Docker");
const WIN_HERE = () => [win32.join(WIN_DOCKER(), "resources", "bin")];
const WIN_APP = () => win32.join(WIN_DOCKER(), "Docker Desktop.exe");
/** The same as lookLine asks, each part as arguments for docker itself. */
const LOOK_PARTS: [string, string[]][] = [
  ["version", ["version", "--format", "{{.Server.Version}}"]],
  ["containers", ["ps", "-a", "--no-trunc", "--format", `{{.ID}}\\t{{.Names}}\\t{{.Image}}\\t{{.State}}\\t{{.Status}}\\t{{.Ports}}\\t${PROJECT_F}`]],
  ["images", ["images", "--no-trunc", "--format", "{{.ID}}\\t{{.Repository}}\\t{{.Tag}}\\t{{.Size}}\\t{{.CreatedSince}}"]],
  ["volumes", ["volume", "ls", "--format", `{{.Name}}\\t${PROJECT_F}`]],
  ["unused", ["volume", "ls", "-q", "--filter", "dangling=true"]],
  ["networks", ["network", "ls", "--no-trunc", "--format", `{{.ID}}\\t{{.Name}}\\t{{.Driver}}\\t${PROJECT_F}`]],
];
const FIND = "D=docker; command -v docker >/dev/null || D=podman";
const PROJECT = '{{.Label "com.docker.compose.project"}}';
const FIXED = new Set(["bridge", "host", "none", "podman"]);
export const CLEAN = { containers: "container prune -f", images: "image prune -a -f", cache: "builder prune -f" } as const;
const no = (text: string) => new AppError("bad_request", text);

/** Changes nothing. Each part begins with a mark that no name can guess. */
const lookLine = (mark: string, sudo: boolean) => `part() { printf '\\n%s %s\\n' '${mark}' "$1"; }
${FIND}; command -v $D >/dev/null || { part missing; exit 0; }
if ! E=$($D ps -q 2>&1 >/dev/null); then
  if ${sudo ? "sudo -n $D ps -q >/dev/null 2>&1" : "false"}; then D="sudo -n $D"; else part closed; printf '%s\\n' "$E"; exit 0; fi
fi
exec 2>/dev/null
part version; $D version --format '{{.Server.Version}}'
part host; [ "$D" = docker ] && $D context inspect --format '{{.Endpoints.docker.Host}}'; echo "\${DOCKER_HOST:-}"
part containers; $D ps -a --no-trunc --format '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}\t{{.Ports}}\t${PROJECT}'
part images; $D images --no-trunc --format '{{.ID}}\t{{.Repository}}\t{{.Tag}}\t{{.Size}}\t{{.CreatedSince}}'
part volumes; $D volume ls --format '{{.Name}}\t${PROJECT}'
part unused; $D volume ls -q --filter dangling=true
part networks; $D network ls --no-trunc --format '{{.ID}}\t{{.Name}}\t{{.Driver}}\t${PROJECT}'
part end`;

export function readPorts(text: string): DockerContainer["ports"] {
  const found = new Map<string, DockerContainer["ports"][number]>();
  for (const one of text.split(",")) {
    const m = /^(?:.*:(\d+)(?:-(\d+))?->)?(\d+)(?:-(\d+))?\/(\w+)$/.exec(one.trim());
    if (!m) continue;
    const [here, inside, end] = [m[1] ? Number(m[1]) : null, Number(m[3]), Number(m[4] ?? m[3])];
    for (let i = 0; i <= Math.min(end - inside, 50); i++) {
      const port = { here: here === null ? null : here + i, inside: inside + i, proto: m[5]! };
      found.set(JSON.stringify(port), port);
    }
  }
  return [...found.values()];
}
/** Null = it was cut off. */
export function readLook(text: string, mark: string): DockerLook | null {
  const parts = new Map(text.split(`\n${mark} `).slice(1).map((p) => [p.slice(0, p.indexOf("\n")), p.slice(p.indexOf("\n") + 1)]));
  const rows = (name: string) => (parts.get(name) ?? "").split("\n").filter((l) => l.trim() !== "").map((l) => l.split("\t").map((c) => plainText(c).trim()));
  const none: DockerLook = { state: "missing", version: null, elsewhere: null, containers: [], images: [], volumes: [], networks: [] };
  if (parts.has("missing")) return none;
  if (parts.has("closed")) return { ...none, state: /permission denied|access denied/i.test(parts.get("closed")!) ? "closed" : "off" };
  if (!parts.has("end")) return null;
  const containers = rows("containers").filter((r) => /^[0-9a-f]{12,64}$/.test(r[0]!)).map(([id, name, image, state, words, ports, project]): DockerContainer => ({
    id: id!, name: name?.split(",")[0] || id!.slice(0, 12), image: image ?? "", words: words ?? "",
    // What was stopped on purpose ends with 0, 137 or 143.
    state: state === "running" ? (/unhealthy/i.test(words ?? "") ? "failed" : "on") : state === "restarting" || state === "removing" ? "changing" : state === "dead" || (state === "exited" && !/\((0|130|137|143)\)/.test(words ?? "")) ? "failed" : "off",
    ports: readPorts(ports ?? ""), project: project || null,
  }));
  const runs = new Set(containers.flatMap((c) => [c.image, c.image.replace(/^sha256:/, "").slice(0, 12)]));
  const unused = new Set(rows("unused").map((r) => r[0]));
  const host = rows("host").map((r) => r[0]!).at(-1) ?? "";
  return {
    state: "on",
    version: rows("version")[0]?.[0] ?? null,
    elsewhere: /^(ssh|tcp|https?):\/\//.test(host) && !/^\w+:\/\/(localhost|127\.|\[::1\])/.test(host) ? host.replace(/^\w+:\/\//, "") : null,
    containers,
    images: rows("images").map(([id, repo, tag, size, made]) => {
      const name = !repo || repo === "<none>" ? null : repo;
      const label = tag && tag !== "<none>" ? tag : "";
      const full = name && label ? `${name}:${label}` : null;
      const short = id!.replace(/^sha256:/, "").slice(0, 12);
      return { id: full ?? id!, name, tag: label, size: size ?? "", made: made ?? "", used: runs.has(short) || (full !== null && (runs.has(full) || (label === "latest" && runs.has(name!)))) };
    }),
    volumes: rows("volumes").map(([id, project]) => ({ id: id!, project: project || null, used: !unused.has(id!) })),
    networks: rows("networks").map(([id, name, driver, project]) => ({ id: id!, name: name ?? "", driver: driver ?? "", project: project || null, fixed: FIXED.has(name ?? "") })),
  };
}
/** "61.4MiB / 7.75GiB" → bytes of the first. */
export function readBytes(text: string): number | null {
  const m = /^([\d.]+)\s*([kKMGT]?)(i?)B/.exec(text.trim());
  return m ? Math.round(Number(m[1]) * (m[3] ? 1024 : 1000) ** ["", "K", "M", "G", "T"].indexOf(m[2]!.toUpperCase())) : null;
}

/** What Docker itself says, in plain words. Null = it is about something else. */
export function dockerProblem(stderr: string): string | null {
  if (/volume is in use|volume .*being used/i.test(stderr)) return "A container still uses this volume, also when it is stopped. Remove the container first.";
  if (/active endpoints|network .*(in use|being used)/i.test(stderr)) return "Containers are still in this network. Stop them first.";
  if (/image (is )?(being )?used|using its referenced image|image is in use/i.test(stderr)) return "A container still uses this image. Remove the container first.";
  if (/dependent child images/i.test(stderr)) return "Other images are built on this one. Remove those first.";
  if (/must be forced|referenced in multiple repositories/i.test(stderr)) return "This image has more than one name. Remove each of them by its name.";
  if (/port is already allocated|address already in use/i.test(stderr)) return "It did not start: another program or container uses its port. Stop that one first.";
  if (/no such (container|image|volume|network|object)/i.test(stderr)) return "This is not there any more. Refresh the list.";
  if (/cannot connect to the docker daemon|failed to connect to the docker api|is the docker daemon running/i.test(stderr)) return "Docker does not run. Start it, then try again.";
  return null;
}

interface DockerDeps {
  /** A folder with another `docker`. */
  bin: string | undefined;
  logs: Logs;
  commands: Commands;
  terminals: Pick<Terminals, "start">;
  master(id: string): Promise<Master>;
  nameOf(id: string): string;
  /** On a server some may only do it as the administrator. */
  change(id: string, line: string, password: string | null): Promise<Changed>;
}

/** Docker or Podman, on this computer (`at` null) or on a server: the same lines for the shell, run here or there. */
export class Docker {
  private readonly deps: DockerDeps;
  /** Docker or Podman is on this computer, running or not. */
  readonly here: boolean;
  private readonly env: NodeJS.ProcessEnv;

  constructor(deps: DockerDeps) {
    this.deps = deps;
    const kept = ["HOME", "USER", "TMPDIR", "XDG_RUNTIME_DIR", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_CERT_PATH", "DOCKER_TLS_VERIFY", "FAKE_DOCKER"];
    if (isWindows()) {
      this.env = { ...windowsBasics(), ...Object.fromEntries(kept.flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]]))), PATH: [deps.bin, process.env.PATH, ...(deps.bin === undefined ? WIN_HERE() : [])].filter(Boolean).join(delimiter) };
      this.here = hasProgram("docker", this.env) || hasProgram("podman", this.env);
      return;
    }
    this.env = { ...Object.fromEntries(kept.flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]]))), PATH: [deps.bin, process.env.PATH, ...(deps.bin === undefined ? HERE : [])].filter(Boolean).join(":") };
    this.here = this.env.PATH!.split(":").some((d) => existsSync(join(d, "docker")) || existsSync(join(d, "podman")));
  }

  /** Windows, this computer: docker, else podman, found in PATH. */
  private get program(): string {
    return hasProgram("docker", this.env) ? "docker" : "podman";
  }
  /** On Windows, this computer: docker itself with these arguments. */
  private async direct(args: readonly string[], timeoutMs = 45_000, signal?: AbortSignal): Promise<ExecResult> {
    const r = await exec(this.program, args, { env: this.env, timeoutMs, apart: true, ...(signal && { signal }) });
    if (r.timedOut) throw new AppError("conflict", "Docker did not answer in time. It may be starting or very busy. Try again in a moment.");
    return r;
  }
  private isDirect = (at: string | null): boolean => at === null && isWindows();
  /** lookLine for Windows: the same parts, asked one by one. */
  private async lookDirect(mark: string): Promise<string> {
    const part = (name: string, text = "") => `\n${mark} ${name}\n${text}`;
    if (!this.here) return part("missing");
    const ps = await this.direct(["ps", "-q"]);
    if (ps.code !== 0) return part("closed", `${ps.stderr}\n`);
    const host = this.program === "docker" ? this.direct(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]) : null;
    const [said, where] = await Promise.all([Promise.all(LOOK_PARTS.map(([, args]) => this.direct(args))), host]);
    const text = LOOK_PARTS.map(([name], i) => part(name, said[i]!.code === 0 ? said[i]!.stdout : "")).join("");
    return `${text}${part("host", `${where?.code === 0 ? where.stdout : ""}\n${this.env.DOCKER_HOST ?? ""}\n`)}${part("end")}`;
  }

  private async run(at: string | null, line: string, timeoutMs = 45_000, signal?: AbortSignal): Promise<ExecResult> {
    const r = at === null ? await exec("/bin/sh", ["-c", line], { env: this.env, timeoutMs, apart: true, ...(signal && { signal }) }) : await (await this.deps.master(at)).runToEnd(`sh -c ${quoted(asSelf(line))}`, { timeoutMs, ...(signal && { signal }) });
    if (r.timedOut) throw new AppError("conflict", "Docker did not answer in time. It may be starting or very busy. Try again in a moment.");
    return r;
  }
  /** As this user, else as the administrator where that needs no password. */
  private line(at: string | null, rest: string): string {
    return `${FIND}; ${at === null ? "" : '$D ps -q >/dev/null 2>&1 || D="sudo -n $D"; '}${rest}`;
  }
  private place = (at: string | null) => (at === null ? { place: DOCKER_HERE, name: "Docker on this computer" } : { place: serverPlace(at), name: this.deps.nameOf(at) });
  private read = async (at: string | null, rest: string, args: readonly string[]): Promise<string[][]> => {
    const r = this.isDirect(at) ? await this.direct(args) : await this.run(at, this.line(at, rest));
    if (r.code !== 0) throw new AppError("conflict", dockerProblem(r.stderr) ?? "Docker could not answer this. Refresh the page and try again.");
    return r.stdout.split("\n").filter((l) => l.trim() !== "").map((l) => l.split("\t").map((c) => plainText(c).trim()));
  };

  async look(at: string | null): Promise<DockerLook> {
    const mark = `@@${randomBytes(12).toString("hex")}@@`;
    const look = readLook(this.isDirect(at) ? await this.lookDirect(mark) : (await this.run(at, lookLine(mark, at !== null))).stdout, mark);
    if (look === null) throw new AppError("conflict", at === null ? "Docker did not answer to the end. Try again." : "The server did not answer to the end. Try again, or connect again.");
    return look;
  }
  async usage(at: string | null): Result<"docker.usage"> {
    const rows = await this.read(at, `$D stats --no-stream --no-trunc --format '{{.ID}}\t{{.CPUPerc}}\t{{.MemUsage}}'`, ["stats", "--no-stream", "--no-trunc", "--format", "{{.ID}}\\t{{.CPUPerc}}\\t{{.MemUsage}}"]);
    return { usage: rows.map(([id, cpu, memory]) => ({ id: id!, cpu: Number.isFinite(Number.parseFloat(cpu ?? "")) ? Number.parseFloat(cpu!) : null, memory: readBytes(memory ?? "") })) };
  }
  async space(at: string | null): Result<"docker.space"> {
    const rows = await this.read(at, `$D system df --format '{{.Type}}\t{{.TotalCount}}\t{{.Size}}\t{{.Reclaimable}}'`, ["system", "df", "--format", "{{.Type}}\\t{{.TotalCount}}\\t{{.Size}}\\t{{.Reclaimable}}"]);
    return { rows: rows.map(([what, count, size, free]) => ({ what: what!, count: count ?? "", size: size ?? "", free: free ?? "" })) };
  }

  /** `by` null = an agent, which writes it down itself. */
  async act({ at, kind, ids, name, do: what, password }: Params<"docker.act">, by: "you" | null = "you"): Result<"docker.act"> {
    const verb = verbOf(kind, what);
    if (ids.length === 0 || ids.length > (kind === "container" ? 200 : 1)) throw no("Choose what to do it with.");
    const r = await this.changed(at, `${verb} ${ids.map((id) => quoted(checkId(kind, id))).join(" ")}`, [...verb.split(" "), ...ids.map((id) => checkId(kind, id))], password, `${{ start: "Start", stop: "Stop", restart: "Restart", remove: "Remove" }[what]} ${kind} ${name}`, by);
    return { asks: r.asks };
  }
  async clean({ at, what, password }: Params<"docker.clean">, by: "you" | null = "you"): Result<"docker.clean"> {
    const line = Object.hasOwn(CLEAN, what) ? CLEAN[what] : null;
    if (line === null) throw no("Choose what to clear.");
    const r = await this.changed(at, line, line.split(" "), password, `Clear ${{ containers: "stopped containers", images: "images nothing uses", cache: "the build cache" }[what]}`, by);
    return r.asks !== null ? { asks: r.asks, freed: null } : { asks: null, freed: /(?:reclaimed space|^Total):\s*(\S+)/im.exec(r.stdout)?.[1] ?? null };
  }
  /** It is in the history whether it worked or not. */
  private async changed(at: string | null, args: string, argv: readonly string[], password: string | null, words: string, by: "you" | null): Promise<{ asks: null; stdout: string } | { asks: "password" | "again" }> {
    const from = Date.now();
    const line = `${FIND}; $D ${args}`;
    const r: Changed = at === null ? { asks: null, problem: null, lost: false, ...(this.isDirect(at) ? await this.direct(argv, 180_000) : await this.run(null, line, 180_000)) } : await this.deps.change(at, line, password);
    if (r.asks !== null) return r;
    if (by !== null) this.deps.commands.add({ by, ...this.place(at), command: words, code: r.code, ms: Date.now() - from });
    if (r.code !== 0) throw new AppError("conflict", r.lost ? "The connection to the server was lost while doing this. Connect again and look whether it was done." : (dockerProblem(r.stderr) ?? (at === null ? null : r.problem) ?? "Docker could not do this. Its log says more."));
    return { asks: null, stdout: r.stdout };
  }

  /** For an agent: the last lines, once. */
  async lastLogs(at: string | null, id: string, lines: number, signal?: AbortSignal): Promise<ExecResult> {
    if (this.isDirect(at)) return both(await this.direct(["logs", "--tail", String(lines), checkId("container", id)], 30_000, signal));
    return this.run(at, logsLine(checkThing({ kind: "container", id }), lines), 30_000, signal);
  }
  /** For an agent: one line for the shell in a container. */
  async inside(at: string | null, id: string, command: string, signal?: AbortSignal): Promise<ExecResult> {
    if (this.isDirect(at)) return this.direct(["exec", checkId("container", id), "sh", "-c", command], 120_000, signal);
    return this.run(at, this.line(at, `$D exec ${quoted(checkId("container", id))} sh -c ${quoted(command)}`), 120_000, signal);
  }
  async about(at: string | null, id: string): Promise<string> {
    if (this.isDirect(at)) {
      const name = checkId("container", id);
      const [info, last] = await Promise.all([this.direct(["inspect", "--format", CONTAINER_ABOUT, name]), this.direct(["logs", "--tail", "30", name])]);
      return masked(plainText(`${both(info).stdout}\nLast lines it wrote:\n${both(last).stdout}`).trim());
    }
    return masked(plainText((await this.run(at, aboutLine(checkThing({ kind: "container", id })))).stdout).trim());
  }
  async watchLog(at: string | null, id: string): Result<"docker.logs"> {
    const line = logsLine(checkThing({ kind: "container", id }), null);
    const why = (_: string, code: number | null) => (code === 0 || code === null ? "" : "The log ended. The container may be gone.");
    if (at !== null) {
      const { child, stop } = (await this.deps.master(at)).follow(asSelf(line));
      return { logId: this.deps.logs.start(serverPlace(at), child, stop, why) };
    }
    const child = isWindows() ? spawnProgram(this.program, ["logs", "--tail", "500", "--follow", checkId("container", id)], { env: this.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }) : spawn("/bin/sh", ["-c", line], { env: this.env, stdio: ["ignore", "pipe", "pipe"] });
    return { logId: this.deps.logs.start(DOCKER_HERE, child, () => void child.kill("SIGTERM"), why) };
  }
  async shell({ at, id, cols, rows }: Params<"docker.shell">): Result<"docker.shell"> {
    const line = this.line(at, `exec $D exec -it ${quoted(checkId("container", id))} sh -c 'command -v bash >/dev/null && exec bash; exec sh'`);
    if (this.isDirect(at)) return this.deps.terminals.start(DOCKER_HERE, { command: findProgram(this.program, this.env) ?? this.program, args: ["exec", "-it", checkId("container", id), "sh", "-c", "command -v bash >/dev/null && exec bash; exec sh"], env: this.env, cols, rows });
    if (at === null) return this.deps.terminals.start(DOCKER_HERE, { command: "/bin/sh", args: ["-c", line], env: this.env, cols, rows });
    const [command, args] = (await this.deps.master(at)).args(["-tt"], asSelf(line));
    return this.deps.terminals.start(serverPlace(at), { command, args, cols, rows });
  }
  /** For the workflows (workflows/services.ts). */
  state(): Promise<"on" | "off" | "missing" | "elsewhere"> {
    if (!this.here) return Promise.resolve("missing");
    // Asked for whenever a file changes.
    if (Date.now() - this.stateAt > 3_000) {
      this.stateAt = Date.now();
      this.known = this.look(null).then(({ state, elsewhere }) => (state === "on" ? (elsewhere === null ? "on" : "elsewhere") : state === "missing" ? "missing" : "off"));
    }
    return this.known;
  }
  private stateAt = 0;
  private known: Promise<"on" | "off" | "missing" | "elsewhere"> = Promise.resolve("off");

  async plain(args: readonly string[], { timeoutMs, signal }: { timeoutMs: number; signal?: AbortSignal }): Promise<ExecResult> {
    if (isWindows()) return exec(this.program, args, { env: this.env, timeoutMs, apart: true, ...(signal && { signal }) });
    return exec("/bin/sh", ["-c", `${FIND}; exec "$D" "$@"`, "sh", ...args], { env: this.env, timeoutMs, apart: true, ...(signal && { signal }) });
  }
  /** Starts the app on this Mac. */
  async open(): Promise<void> {
    if (isWindows()) {
      const app = WIN_APP();
      if (this.deps.bin !== undefined || !existsSync(app)) throw new AppError("conflict", "Docker Desktop was not found on this computer. Start Docker the way you usually do, then refresh.");
      spawn(app, [], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
      return;
    }
    const app = this.deps.bin === undefined ? APPS.find((a) => existsSync(a)) : undefined;
    if (!app || (await exec("/usr/bin/open", ["-g", "-a", app])).code !== 0) throw new AppError("conflict", "The app Docker was not found on this Mac. Start Docker the way you usually do, then refresh.");
  }
}

/** What it wrote to both, as `2>&1` gives it. */
const both = (r: ExecResult): ExecResult => ({ ...r, stdout: r.stdout + r.stderr, stderr: "" });

function verbOf(kind: DockerKind, what: DockerDo): string {
  const verb = kind === "container" ? { start: "start", stop: "stop", restart: "restart", remove: "rm -f" }[what] : what === "remove" ? { image: "rmi", volume: "volume rm", network: "network rm" }[kind] : undefined;
  if (!verb) throw no("This can't be done with it.");
  return verb;
}
function checkId(kind: DockerKind, id: string): string {
  if (!(kind === "image" ? /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,400}$/ : /^[A-Za-z0-9][A-Za-z0-9_.-]{0,250}$/).test(id)) throw no("This can't be found any more. Refresh the list and choose it again.");
  return id;
}
