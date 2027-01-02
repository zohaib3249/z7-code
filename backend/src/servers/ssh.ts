import type { ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HostAsk, ServerFields } from "../../../shared/servers.ts";
import { AppError } from "../lib/errors.ts";
import { quoted } from "./names.ts";
import { exec, type ExecResult } from "../lib/exec.ts";
import { locked, lockProblem, sshFolderOf } from "../lib/lock.ts";
import { spawnProgram, windowsBasics } from "../lib/onWindows.ts";
import { system, systemFor } from "../system/index.ts";

// Every server has one signed-in ssh of its own (a "master"). Terminals, files and commands go through its socket and
// can't sign in by themselves. The socket is as good as the password, so its folder is closed to agents (lib/lock.ts).
// ssh of Windows has no such sockets: there each command signs in by itself, with a key or as this computer does, and
// the master only holds a connection open to tell whether the server is still there.

const CONNECT_S = 15;
const SIGN_IN_MS = 45_000;
/** Its own name for a server in the file of known hosts. One file per server, so the host may be any. */
const ALIAS = "z7-server";
/** ssh asks this for the password; it gets it from the app over a socket that answers once. Nothing is on a command line or on the disk. */
const ASKPASS = `#!/bin/sh
a=$(printf '%s\\n' "$1" | /usr/bin/nc -U "$Z7_ASKPASS") || exit 1
[ -n "$a" ] || exit 1
printf '%s\\n' "$a"
`;

export type SshWhy = "host" | "key-open" | "other";
export class SshError extends AppError {
  readonly why: SshWhy;
  readonly asks: Shown | null;
  constructor(why: SshWhy, message: string, asks: Shown | null = null) {
    super("conflict", message);
    this.why = why;
    this.asks = asks;
  }
}
/** What a server shows about itself. `line` = "ssh-ed25519 AAAA…". */
export type Shown = HostAsk & { line: string };

/** Those that run now, so none outlives this server. */
const live = new Set<ChildProcess>();
process.on("exit", () => {
  for (const c of live) c.kill("SIGKILL");
});

export const keyPath = (path: string): string => path.replace(/^~(?=\/|$)/, homedir());
export const fingerprintOf = (line: string): string => `SHA256:${createHash("sha256").update(Buffer.from(line.split(" ")[1] ?? "", "base64")).digest("base64").replace(/=+$/, "")}`;
const kindOf = (line: string): string => line.split(" ")[0]!.replace(/^ssh-|-nistp\d+$|^ecdsa-sha2.*/g, (m) => (m.startsWith("ecdsa") ? "ecdsa" : "")).toUpperCase();

export class Ssh {
  readonly folder: string;
  private readonly program: string;

  constructor({ dataDir, program = system.tools.ssh.program }: { dataDir: string; program?: string | undefined }) {
    this.folder = sshFolderOf(dataDir);
    this.program = program;
  }

  /** Only this user may be in there: somebody else could have made it first, when it is in /tmp. */
  private prepare(): void {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    // Without modes for others the folder is in the user's own profile, which only they can open (Windows); and there is no password to ask for.
    if (!system.tools.ssh.fileModes) return;
    const at = lstatSync(this.folder);
    if (!at.isDirectory() || at.uid !== process.getuid!()) throw new AppError("conflict", "Another user of this computer blocks the folder for connections. Restart the computer, then try again.");
    if ((at.mode & 0o077) !== 0) chmodSync(this.folder, 0o700);
    const ask = join(this.folder, "askpass");
    if (!existsSync(ask) || readFileSync(ask, "utf8") !== ASKPASS) writeFileSync(ask, ASKPASS, { mode: 0o700 });
  }

  /** The app ended in the middle the last time: what is still signed in goes. */
  async sweep(): Promise<void> {
    if (!existsSync(this.folder)) return;
    this.prepare();
    for (const name of readdirSync(this.folder).filter((n) => n !== "askpass")) {
      if (name.startsWith("m-")) await exec(this.program, ["-F", "none", "-S", join(this.folder, name), "-O", "exit", ALIAS], { timeoutMs: 3_000 });
      rmSync(join(this.folder, name), { force: true });
    }
  }

  /** `known` = the line of the server the user said yes to. Without one nothing is signed in; the error says what to ask. */
  async connect(f: ServerFields, secret: string | null, known: string | null, signal: AbortSignal): Promise<Master> {
    this.prepare();
    if (f.key !== null) checkKey(f.key);
    if (known === null) throw this.ask(await this.scan(f, signal), null);
    if (!system.tools.ssh.sharesSignIn) return this.connectEach(f, secret, known, signal);
    const id = randomBytes(4).toString("hex");
    const socket = join(this.folder, `m-${id}`);
    const hosts = this.hosts(id, known);
    const pass = secret === null ? null : new Pass(join(this.folder, `a-${id}`), secret);
    try {
      await pass?.ready;
      const child = this.spawn(f, hosts, ["-M", "-N", "-S", socket, "-o", "StrictHostKeyChecking=yes"], pass);
      const master = new Master(this.program, child, socket);
      const until = Date.now() + SIGN_IN_MS;
      while (!existsSync(socket) && !master.over && !signal.aborted && Date.now() < until) await Promise.race([master.gone, new Promise((r) => setTimeout(r, 40))]);
      if (existsSync(socket) && !master.over && !signal.aborted) return master;
      const slow = !master.over && !signal.aborted;
      await master.end();
      if (signal.aborted) throw new SshError("other", "Stopped.");
      if (/host key verification failed|identification has changed|host key for .* has changed/i.test(master.said)) throw this.ask(await this.scan(f, signal), known);
      throw new SshError("other", slow ? `${f.host} did not finish the sign-in in ${SIGN_IN_MS / 1000} seconds. Try again later, or ask who runs the server.` : problemOf(master.said, f, pass?.more ?? null, secret !== null));
    } finally {
      pass?.close();
      rmSync(hosts, { force: true });
    }
  }

  /** Windows: it is tried once, then a connection is held open, and each command signs in the same way by itself. */
  private async connectEach(f: ServerFields, secret: string | null, known: string | null, signal: AbortSignal): Promise<Master> {
    if (secret !== null) throw new SshError("other", "On Windows, Z7 Code can't sign in with a password or with a key that has a passphrase yet. Use a key without a passphrase, or sign in as this computer does, then connect again.");
    const id = randomBytes(4).toString("hex");
    const hosts = this.hosts(id, known);
    const each = ["-o", "StrictHostKeyChecking=yes", "-o", "BatchMode=yes"];
    let kept = false;
    try {
      const trial = this.spawn(f, hosts, ["-T", ...each], null, ["exit"]);
      let said = "";
      trial.stderr!.setEncoding("utf8").on("data", (t: string) => (said = (said + t).slice(-8_000)));
      const stop = () => trial.kill("SIGKILL");
      signal.addEventListener("abort", stop, { once: true });
      const timer = setTimeout(stop, SIGN_IN_MS);
      const code = await new Promise<number | null>((done) => trial.once("close", done).once("error", () => done(null)));
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (signal.aborted) throw new SshError("other", "Stopped.");
      if (code !== 0) {
        if (/host key verification failed|identification has changed|host key for .* has changed/i.test(said)) throw this.ask(await this.scan(f, signal), known);
        throw new SshError("other", problemOf(said, f, null, false));
      }
      const keeper = this.spawn(f, hosts, ["-N", "-T", ...each], null);
      kept = true;
      // The file of the known host goes when the connection does.
      return new Master(this.program, keeper, hosts, (options, command) => [this.program, this.argsFor(f, hosts, [...options, ...each], command).args]);
    } finally {
      if (!kept) rmSync(hosts, { force: true });
    }
  }

  private ask(line: string, known: string | null): SshError {
    const shown = { line, kind: kindOf(line), fingerprint: fingerprintOf(line), before: known === null ? null : fingerprintOf(known) };
    return new SshError("host", known === null ? "This server was not used here before. Compare its fingerprint, then trust it." : "The server shows another fingerprint than before.", shown);
  }

  /** What key the server proves to have; nobody signs in for that. */
  private async scan(f: ServerFields, signal: AbortSignal): Promise<string> {
    const hosts = this.hosts(randomBytes(4).toString("hex"), null);
    try {
      const child = this.spawn({ ...f, signIn: f.signIn === "computer" ? "computer" : "password", key: null }, hosts, ["-T", "-o", "StrictHostKeyChecking=accept-new", "-o", "PreferredAuthentications=none"], null, ["exit"]);
      let said = "";
      child.stderr!.setEncoding("utf8").on("data", (t: string) => (said = (said + t).slice(-8_000)));
      const stop = () => child.kill("SIGKILL");
      signal.addEventListener("abort", stop, { once: true });
      const timer = setTimeout(stop, SIGN_IN_MS);
      await gone(child);
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (signal.aborted) throw new SshError("other", "Stopped.");
      const line = readFileSync(hosts, "utf8").split("\n").find((l) => l.startsWith(`${ALIAS} `))?.slice(ALIAS.length + 1).trim();
      if (!line) throw new SshError("other", problemOf(said, f, null, false));
      return line;
    } finally {
      rmSync(hosts, { force: true });
    }
  }

  private hosts(id: string, line: string | null): string {
    const at = join(this.folder, `h-${id}`);
    writeFileSync(at, line === null ? "" : `${ALIAS} ${line}\n`, { mode: 0o600 });
    return at;
  }

  private spawn(f: ServerFields, hosts: string, more: string[], pass: Pass | null, command: string[] = []): ChildProcess {
    const own = f.signIn === "computer";
    const { args, env } = this.argsFor(f, hosts, more, command, pass);
    // The settings of ssh can name programs, and an agent can write there: behind the lock those get no further than the agent.
    const line: [string, string[]] = own && lockProblem("ssh") === null ? locked(this.program, args, { env, open: [this.folder] }) : [this.program, args];
    const child = spawnProgram(...line, { env, stdio: ["ignore", "ignore", "pipe"], detached: true, windowsHide: true });
    live.add(child);
    void gone(child).then(() => live.delete(child));
    return child;
  }

  private argsFor(f: ServerFields, hosts: string, more: string[], command: string[], pass: Pass | null = null): { args: string[]; env: NodeJS.ProcessEnv } {
    const own = f.signIn === "computer";
    const set = (o: Record<string, string | number>) => Object.entries(o).flatMap(([k, v]) => ["-o", `${k}=${v}`]);
    const args = [
      // Only what is chosen in the form counts, unless the user wants ssh as it is set up on this computer.
      ...(own ? [] : ["-F", "none"]),
      ...more,
      ...set({ UserKnownHostsFile: system.tools.ssh.settingsPath(hosts), GlobalKnownHostsFile: system.tools.ssh.nowhere, HostKeyAlias: ALIAS, UpdateHostKeys: "no", CheckHostIP: "no", VerifyHostKeyDNS: "no", ConnectTimeout: CONNECT_S, ServerAliveInterval: 15, ServerAliveCountMax: 3, NumberOfPasswordPrompts: 1, ClearAllForwardings: "yes", ForwardAgent: "no", ForwardX11: "no", PermitLocalCommand: "no", ControlPersist: "no", RemoteCommand: "none", LogLevel: "ERROR" }),
      ...(own ? set({ BatchMode: "yes" }) : set({ IdentitiesOnly: "yes", IdentityAgent: "none", ...(f.key === null ? { PubkeyAuthentication: "no" } : {}) })),
      ...(more.some((m) => m.startsWith("PreferredAuthentications")) || own ? [] : set({ PreferredAuthentications: f.signIn === "key" ? "publickey" : "password,keyboard-interactive" })),
      ...(f.key === null ? [] : ["-i", keyPath(f.key)]),
      ...(own && f.port === 22 ? [] : ["-p", String(f.port)]),
      ...(f.user === "" ? [] : ["-l", f.user]),
      "--",
      f.host,
      ...command,
    ];
    const env: NodeJS.ProcessEnv = { ...windowsBasics(), ...Object.fromEntries(["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", ...(own ? ["SSH_AUTH_SOCK"] : []), ...Object.keys(process.env).filter((k) => k.startsWith("FAKE_"))].map((k) => [k, process.env[k]])), LC_ALL: "C", ...(pass === null ? {} : { SSH_ASKPASS: join(this.folder, "askpass"), SSH_ASKPASS_REQUIRE: "force", Z7_ASKPASS: pass.socket }) };
    return { args, env };
  }
}

/** ssh splits this setting at spaces, as in "C:\Users\Ann Lee": in quotes, and with the slashes it reads anywhere. */
export const hostsFileOnWindows = (path: string): string => systemFor("win32").tools.ssh.settingsPath(path);

const gone = (child: ChildProcess): Promise<void> => new Promise((done) => (child.exitCode !== null || child.signalCode !== null ? done() : child.once("close", () => done()).once("error", () => done())));

/** One signed-in connection. */
export class Master {
  readonly socket: string;
  readonly gone: Promise<void>;
  over = false;
  said = "";
  private readonly program: string;
  private readonly child: ChildProcess;
  /** Windows: how a command signs in by itself. */
  private readonly each: ((options: readonly string[], command: string[]) => [string, string[]]) | null;

  /** `socket` is removed when it is gone; on Windows that is the file of the known host. */
  constructor(program: string, child: ChildProcess, socket: string, each: Master["each"] = null) {
    this.program = program;
    this.child = child;
    this.socket = socket;
    this.each = each;
    child.stderr!.setEncoding("utf8").on("data", (t: string) => (this.said = (this.said + t).slice(-8_000)));
    this.gone = gone(child).then(() => {
      this.over = true;
      rmSync(socket, { force: true });
    });
  }

  /** The command line for something that goes through it. If it is gone, ssh fails instead of signing in anew. */
  args(options: readonly string[], ...command: string[]): [string, string[]] {
    if (this.each !== null) return this.each(options, command);
    return [this.program, ["-F", "none", "-S", this.socket, "-o", "ControlMaster=no", "-o", "ProxyCommand=/usr/bin/false", "-o", "BatchMode=yes", "-o", "LogLevel=ERROR", ...options, "--", ALIAS, ...command]];
  }

  start(options: readonly string[], ...command: string[]): ChildProcess {
    const child = spawnProgram(...this.args(options, ...command), { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: { ...windowsBasics(), PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: "C", ...(process.env.FAKE_SSH ? { FAKE_SSH: process.env.FAKE_SSH } : {}) } });
    child.stdin!.on("error", () => {});
    live.add(child);
    void gone(child).then(() => live.delete(child));
    return child;
  }

  /** Runs to its end. `command` is a line for the shell of the server. */
  run(command: string, { signal, timeoutMs = 60_000, input, maxBytes }: { signal?: AbortSignal; timeoutMs?: number; input?: string; maxBytes?: number } = {}): Promise<ExecResult> {
    return exec(...this.args(["-T"], command), { timeoutMs, ...(signal && { signal }), ...(input !== undefined && { input }), ...(maxBytes && { maxBytes }) });
  }

  /**
   * One that can be stopped. When ssh on this side is ended, the server lets a command run on, so it says its number
   * first and is ended by that. It runs in the user's own shell all the same.
   */
  follow(command: string): Followed {
    const child = this.start(["-T"], `exec sh -c 'echo "${PID} $$" >&2; exec "\${SHELL:-/bin/sh}" -c "$1"' z7 ${quoted(command)}`);
    child.stdin!.end();
    let head = "";
    let pid: string | null = null;
    let read = false;
    let stopped = false;
    let done = (_: number | null) => {};
    const ended = new Promise<number | null>((d) => (done = d));
    const onErr = (take: (text: string) => void) => (d: string) => {
      if (read) return take(d);
      head += d;
      if (!head.includes("\n")) return;
      read = true;
      const m = new RegExp(`^${PID} (\\d+)\\n`).exec(head);
      pid = m?.[1] ?? null;
      const rest = m ? head.slice(m[0].length) : head;
      if (rest !== "") take(rest);
      if (stopped) kill();
    };
    const kill = () => {
      if (pid !== null && Number(pid) > 1) void this.run(`kill -TERM -${pid} 2>/dev/null; sleep 1; kill -KILL -${pid} 2>/dev/null; true`, { timeoutMs: 10_000 });
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      kill();
      // The connection holds the other ends of these.
      setTimeout(() => {
        child.kill("SIGTERM");
        child.stdout!.destroy();
        child.stderr!.destroy();
        done(null);
      }, 1_500).unref();
    };
    child.once("close", (code) => {
      if (!read && head !== "") read = true;
      done(code);
    });
    child.once("error", () => done(null));
    return { child, ended, onErr, stop };
  }
  /** The same to its end. */
  async runToEnd(command: string, { signal, timeoutMs = 60_000, maxBytes = 8 * 1024 * 1024 }: { signal?: AbortSignal; timeoutMs?: number; maxBytes?: number } = {}): Promise<ExecResult> {
    const f = this.follow(command);
    let [stdout, stderr, timedOut] = ["", "", false];
    const add = (more: number) => {
      if (stdout.length + stderr.length + more > maxBytes) f.stop();
    };
    f.child.stdout!.setEncoding("utf8").on("data", (d: string) => (add(d.length), (stdout += d)));
    f.child.stderr!.setEncoding("utf8").on("data", f.onErr((d) => (add(d.length), (stderr += d))));
    const late = setTimeout(() => ((timedOut = true), f.stop()), timeoutMs);
    signal?.addEventListener("abort", f.stop, { once: true });
    if (signal?.aborted) f.stop();
    const code = await f.ended;
    clearTimeout(late);
    signal?.removeEventListener("abort", f.stop);
    return { code, stdout, stderr, missing: false, timedOut };
  }

  async end(): Promise<void> {
    if (this.over) return;
    this.child.kill("SIGTERM");
    const late = setTimeout(() => this.child.kill("SIGKILL"), 1_500);
    await this.gone;
    clearTimeout(late);
  }
}

const PID = "@@z7";
export interface Followed {
  child: ChildProcess;
  /** Null = it was stopped, or the connection is gone. */
  ended: Promise<number | null>;
  /** To read what it complains about, without its number. */
  onErr(take: (text: string) => void): (text: string) => void;
  stop(): void;
}

/** Gives the password away once, to the one who asks over its socket. */
class Pass {
  readonly socket: string;
  readonly ready: Promise<void>;
  /** `code` = the server asked for something else besides. */
  more: "given" | "code" | null = null;
  private readonly server;

  constructor(socket: string, secret: string) {
    this.socket = socket;
    let left: string | null = secret;
    this.server = createServer({ allowHalfOpen: true }, (c) => {
      let asked = "";
      c.on("error", () => {});
      c.setEncoding("utf8").on("data", (t: string) => {
        asked += t;
        if (!asked.includes("\n") && asked.length < 4_000) return;
        const wanted = /pass(word|phrase)|kennwort|PIN for/i.test(asked);
        const fine = wanted && left !== null;
        if (fine) this.more = "given";
        else if (!wanted) this.more = "code";
        c.end(fine ? `${left}\n` : "");
        if (fine) left = null;
      });
    });
    this.ready = new Promise((done, fail) => this.server.once("error", fail).listen(socket, () => (chmodSync(socket, 0o600), done())));
  }
  close(): void {
    this.server.close();
    rmSync(this.socket, { force: true });
  }
}

/** ssh refuses a key that others can read. Its content is not looked at. */
export function checkKey(path: string): void {
  const at = keyPath(path);
  const stat = statSync(at, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new SshError("other", "The key file is not there any more. Choose it again.");
  if (/\.ppk$/i.test(at)) throw new SshError("other", "This key is made for PuTTY, and ssh can't use it. In PuTTYgen choose “Export OpenSSH key”, then choose that file here.");
  if (/\.pub$/i.test(at)) throw new SshError("other", "This is the public half of a key. Choose the file with the same name without “.pub”.");
  // Windows has no such modes; its ssh looks at who may read the file itself, and says so.
  if (system.tools.ssh.fileModes && (stat.mode & 0o077) !== 0 && stat.uid === process.getuid!()) throw new SshError("key-open", "Other users of this computer can read this key file, so ssh refuses it. Change it so that only you can read it, then connect again.");
}
export function closeKey(path: string): void {
  const at = keyPath(path);
  const stat = existsSync(at) ? statSync(at) : null;
  if (!stat?.isFile()) throw new AppError("not_found", "The key file is not there any more. Choose it again.");
  try {
    chmodSync(at, 0o600);
  } catch {
    throw new AppError("conflict", "The key file belongs to another user of this computer, so it can't be changed. Copy it into your own folder and choose the copy.");
  }
}

/** What ssh complains about, in plain words. */
export function problemOf(said: string, f: ServerFields, more: string | null, hadSecret: boolean): string {
  const has = (r: RegExp) => r.test(said);
  const at = f.port === 22 ? f.host : `${f.host}, port ${f.port}`;
  if (has(/could not resolve hostname/i)) return `No server with the name ${f.host} was found. Check how it is written, and whether this computer is online or needs a VPN.`;
  if (has(/connection refused/i)) return `${at} is there, but takes no ssh connections. Check the port, and whether ssh runs on the server.`;
  if (has(/timed out|no route to host|network is unreachable|host is down|operation timed out/i)) return `${at} does not answer. Check the address, whether the server runs, whether its firewall lets you in, or whether you need a VPN.`;
  if (more === "code" || has(/keyboard-interactive.*verification code/i)) return "The server asks for something besides the password, like a code. The app can't answer that. Use “Like in my terminal”, or a key.";
  if (has(/error in libcrypto|invalid format|not a private key|unknown or unsupported key type/i)) return "ssh can't read this file as a key. Choose the private key (often .pem, or without an ending).";
  if (f.signIn === "key" && more === "given") return "The passphrase of the key is not right, or the server does not know this key. Check both in the settings of this server.";
  if (f.signIn === "key" && !hadSecret && has(/passphrase|load key|sign_and_send_pubkey|read_passphrase/i)) return "This key has a passphrase. Add it in the settings of this server.";
  if (has(/too many authentication failures/i)) return "The server refused after too many tries. Wait a few minutes, then try again with the right key or password.";
  if (has(/permission denied/i)) {
    if (f.signIn === "password") return has(/\((?!.*password)[^)]*\)/) && !has(/keyboard-interactive/) ? `The server takes no passwords, only keys. Change how to sign in to “Key file”.` : `The server refused the user ${f.user} with this password. Check both.`;
    if (f.signIn === "key") return `The server refused the user ${f.user} with this key. Check the user, and that the key was added on the server.${hadSecret ? "" : " If the key has a passphrase, add it too."}`;
    return "The server refused the sign-in that ssh on this computer uses. Try “ssh” with this server in a terminal, or choose a key file or password here.";
  }
  if (has(/proxycommand|proxyjump|stdio forwarding failed/i)) return "The server on the way did not let the connection through. Try “ssh” with this server in a terminal to see why.";
  if (has(/no matching (host key|key exchange|cipher|mac)/i)) return "This server only speaks an old kind of ssh that is not safe any more. Ask who runs it to update it.";
  if (has(/connection (closed|reset)|kex_exchange_identification|broken pipe/i)) return `${at} closed the connection before the sign-in. Try again in a minute; if it stays so, ask who runs the server.`;
  if (has(/bad (owner|configuration)|configuration option|no such file/i)) return "ssh on this computer has a mistake in its settings. Try “ssh” with this server in a terminal to see which, or choose a key file or password here.";
  return `The connection to ${at} did not work. Check the address and the sign-in, then try again.`;
}
/** Why something that ran through a connection did not begin. */
export function sessionProblem(stderr: string): string | null {
  if (/session open refused|open failed|administratively prohibited/i.test(stderr)) return "The server allows no more at once over this connection. Close a terminal, then try again.";
  if (/connection closed by unknown|control socket|mux_client|master is dead|broken pipe/i.test(stderr)) return "The connection to the server was lost. Connect again.";
  return null;
}
