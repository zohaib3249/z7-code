import { randomBytes, randomUUID } from "node:crypto";
import { type Dirent, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { type Cluster, clusterPlace, DOCKER_HERE, type FileTask, type FoundServer, type HostAsk, looksLive, type Server, type ServerDo, type ServerFields, type ServerMethods, type ServerOverview, serverPlace, type ServerThing } from "../../../shared/servers.ts";
import type { Kube } from "../database/kube/kube.ts";
import { checkContext, checkNamespace } from "../database/kube/names.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { KEPT_IN, type Secrets } from "../lib/keychain.ts";
import type { Terminals } from "../workspace/terminals.ts";
import { Access } from "./access.ts";
import { Clusters, readName } from "./clusters.ts";
import { Commands, type Past } from "./commands.ts";
import { doFiles, listFolder, readText, writeText } from "./files.ts";
import { Docker } from "./docker.ts";
import { savedHosts, savedKeys } from "./keep.ts";
import { Lan, type LanOptions } from "./lan.ts";
import { Logs } from "./logs.ts";
import { checkPath, checkServer, quoted } from "./names.ts";
import { aboutLine, actionLine, actionProblem, asAdmin, asSelf, checkThing, logsLine } from "./operate.ts";
import { type Admin, readOverview, script } from "./overview.ts";
import { masked, plainText } from "./mask.ts";
import { Sftp } from "./sftp.ts";
import { fingerprintOf, keyPath, type Master, sessionProblem, type Shown, type Ssh, SshError } from "./ssh.ts";
import { Transfers } from "./transfers.ts";
import { checkPort, leadThrough, Tunnels } from "./tunnels.ts";

type Params<M extends keyof ServerMethods> = ServerMethods[M]["params"];
type Result<M extends keyof ServerMethods> = Promise<ServerMethods[M]["result"]>;

interface Live {
  state: Server["state"];
  problem: string | null;
  note: string | null;
  keyOpen: boolean;
  asks: Shown | null;
  at: string | null;
  master: Master | null;
  connecting: Promise<Master> | null;
  stop: AbortController;
  sftp: Promise<Sftp> | null;
  /** Found out once for each connection. */
  admin: Admin | null;
  /** For sudo. Only here, and only while it is connected. */
  password: string | null;
  looking: Promise<ServerOverview> | null;
}
interface Row {
  fields: ServerFields;
  hasSecret: boolean;
  hostKey: string | null;
}
const fresh = (): Live => ({ state: "off", problem: null, note: null, keyOpen: false, asks: null, at: null, master: null, connecting: null, stop: new AbortController(), sftp: null, admin: null, password: null, looking: null });
const LOST = "The connection to the server was lost while doing this. Connect again and look whether it was done.";
const keychainName = (id: string) => `server:${id}`;
const NOT_THERE = new AppError("not_found", "This server is not in your list any more. Choose another one.");
const shown = (asks: Shown | null): HostAsk | null => asks && { kind: asks.kind, fingerprint: asks.fingerprint, before: asks.before };

export interface ServersDeps {
  db: DatabaseSync;
  secrets: Secrets;
  changes: Changes;
  ssh: Ssh;
  kube: Kube;
  /** Where clusters go that are added here. */
  kubeconfig: string;
  /** The program of AWS. */
  aws?: string | undefined;
  terminals: Pick<Terminals, "start" | "closeOf">;
  /** The user's folder Downloads. */
  downloads: string;
  /** A folder with another `docker`, for trying things out without the real one. */
  docker?: string | undefined;
  /** Another way to tell who comes in through an open port, for tests. */
  who?: ConstructorParameters<typeof Tunnels>[0];
  /** Another network to look at, for tests. */
  lan?: LanOptions;
}

/** The saved servers and what is open to each. */
export class Servers {
  readonly commands: Commands;
  readonly transfers: Transfers;
  readonly clusters: Clusters;
  readonly tunnels: Tunnels;
  readonly logs = new Logs();
  readonly access: Access;
  readonly docker: Docker;
  private readonly lan: Lan;
  private scanning: Promise<FoundServer[]> | null = null;
  /** For what an agent asks of a cluster. */
  readonly kube: { kubectl: Kube["kubectl"]; clusters: Clusters };
  private readonly deps: ServersDeps;
  private readonly live = new Map<string, Live>();
  /** Keys that servers showed while the page is open, by fingerprint: a yes names only that. */
  private readonly seen = new Map<string, string>();
  private closed = false;

  constructor(deps: ServersDeps) {
    this.deps = deps;
    this.commands = new Commands(deps.db, deps.changes);
    this.clusters = new Clusters(deps.kube, { config: deps.kubeconfig, aws: deps.aws });
    this.kube = { kubectl: deps.kube.kubectl, clusters: this.clusters };
    this.access = new Access(deps.db, deps.changes);
    this.tunnels = new Tunnels(deps.who);
    this.lan = new Lan(deps.lan);
    this.docker = new Docker({ bin: deps.docker, logs: this.logs, commands: this.commands, terminals: deps.terminals, master: (id) => this.master(id), nameOf: (id) => this.row(id).fields.name, change: (id, line, password) => this.change(id, line, true, password) });
    this.transfers = new Transfers({ changes: deps.changes, downloads: deps.downloads, open: async (id) => Sftp.open(await this.master(id)) });
  }

  start(): void {
    void this.deps.ssh.sweep().catch((err: unknown) => console.error("could not tidy up old connections to servers", err));
  }
  async close(): Promise<void> {
    this.closed = true;
    this.commands.stopAll();
    this.transfers.stopAll();
    this.logs.close();
    void this.deps.terminals.closeOf(DOCKER_HERE);
    this.tunnels.closeAll();
    await Promise.all([...this.live.keys()].map((id) => this.disconnect(id)));
  }

  // ---------- the list ----------

  list(): Server[] {
    return (this.deps.db.prepare("SELECT id FROM servers ORDER BY created_at, rowid").all() as { id: string }[]).map((r) => this.get(r.id));
  }
  get(id: string): Server {
    const { fields, hasSecret, hostKey } = this.row(id);
    const l = this.live.get(id) ?? fresh();
    return { id, fields, hasSecret, agents: this.access.of(serverPlace(id)), state: l.state, problem: l.problem, note: l.note, keyOpen: l.keyOpen, asks: shown(l.asks), fingerprint: hostKey === null ? null : fingerprintOf(hostKey), at: l.at };
  }
  private row(id: string): Row {
    const r = this.deps.db.prepare("SELECT fields_json, has_secret, host_key FROM servers WHERE id = ?").get(id) as { fields_json: string; has_secret: number; host_key: string | null } | undefined;
    if (!r) throw NOT_THERE;
    return { fields: JSON.parse(r.fields_json) as ServerFields, hasSecret: r.has_secret === 1, hostKey: r.host_key };
  }
  tell(): void {
    this.deps.changes.tell("servers");
  }

  async save({ id, fields: given, secret, trust }: Params<"servers.save">): Result<"servers.save"> {
    const fields = checkServer(given);
    const before = id === null ? null : this.row(id);
    const at = id ?? randomUUID();
    const same = before !== null && before.fields.host === fields.host && before.fields.port === fields.port;
    // What was saved belongs to the way of signing in it was typed for.
    const usable = before !== null && before.hasSecret && before.fields.signIn === fields.signIn && before.fields.key === fields.key;
    let hasSecret = usable && secret === null;
    if (fields.signIn !== "computer" && secret) {
      await this.deps.secrets.set(keychainName(at), secret);
      hasSecret = true;
    } else if (before?.hasSecret && !hasSecret) await this.deps.secrets.remove(keychainName(at));
    if (fields.signIn === "password" && !hasSecret) throw new AppError("bad_request", "Type the password, or choose another way to sign in.");
    const hostKey = (trust === null ? undefined : this.seen.get(`${fields.host}:${fields.port} ${trust}`)) ?? (same ? before.hostKey : null);
    if (before) {
      await this.disconnect(at);
      this.live.delete(at);
      this.deps.db.prepare("UPDATE servers SET fields_json = ?, has_secret = ?, host_key = ? WHERE id = ?").run(JSON.stringify(fields), Number(hasSecret), hostKey, at);
    } else this.deps.db.prepare("INSERT INTO servers (id, fields_json, has_secret, host_key, created_at) VALUES (?, ?, ?, ?, ?)").run(at, JSON.stringify(fields), Number(hasSecret), hostKey, new Date().toISOString());
    this.tell();
    return this.get(at);
  }

  async remove(id: string): Promise<void> {
    this.row(id);
    await this.disconnect(id);
    // First the password: without its row nobody would find it again.
    await this.deps.secrets.remove(keychainName(id));
    for (const c of this.commands.saved()) if (c.servers?.includes(id)) c.servers.length === 1 ? this.commands.forget(c.id) : this.commands.keep({ ...c, servers: c.servers.filter((s) => s !== id) });
    this.access.forget(serverPlace(id));
    this.deps.db.prepare("DELETE FROM servers WHERE id = ?").run(id);
    this.live.delete(id);
    this.tell();
  }

  /** The user's switch "Let agents use this". */
  async letAgents({ place, may, namespaces, for: how, threadId, typed }: Params<"servers.letAgents">): Promise<void> {
    if (!["no", "look", "ask", "all"].includes(may)) throw new AppError("bad_request", "Choose what agents may do.");
    const name = await this.nameOf(place);
    if (may === "all" && looksLive(`${name} ${place}`) && typed?.trim() !== name) throw new AppError("bad_request", `“${name}” looks like the one real people use. Type its name to let agents do everything there.`);
    if (how === "chat" && !threadId) throw new AppError("bad_request", "Choose the chat it is for.");
    this.access.set(place, { may, namespaces: namespaces?.length ? namespaces.map(checkNamespace) : null, threadId: how === "chat" ? threadId : null, until: how === "hour" ? new Date(Date.now() + 3_600_000).toISOString() : null });
  }
  /** Of a server or cluster that is there. */
  async nameOf(place: string): Promise<string> {
    if (place === DOCKER_HERE) return "Docker on this computer";
    const [kind, at] = [place.slice(0, place.indexOf(":")), place.slice(place.indexOf(":") + 1)];
    if (kind === "server") return this.row(at).fields.name;
    if (kind === "cluster" && (await this.clusters.list()).some((c) => c.context === at)) return readName(at).name;
    throw new AppError("not_found", "This is not in your list any more. Choose another one.");
  }

  // ---------- connections ----------

  async try({ id, fields: given, secret, trust }: Params<"servers.try">): Result<"servers.try"> {
    let master: Master | null = null;
    try {
      const fields = checkServer(given);
      const before = id === null ? null : this.row(id);
      const known = (trust === null ? undefined : this.seen.get(`${fields.host}:${fields.port} ${trust}`)) ?? (before && before.fields.host === fields.host && before.fields.port === fields.port ? before.hostKey : null);
      const word = secret || (before?.hasSecret && before.fields.signIn === fields.signIn && before.fields.key === fields.key ? await this.deps.secrets.get(keychainName(id!)) : null);
      if (fields.signIn === "password" && !word) throw new AppError("bad_request", "Type the password first.");
      master = await this.deps.ssh.connect(fields, word, known, new AbortController().signal);
      return { ok: true, message: `Signed in${fields.user === "" ? "" : ` as ${fields.user}`}.`, keyOpen: false, asks: null };
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      if (err instanceof SshError && err.asks) this.remember(checkServer(given), err.asks);
      return { ok: false, message: err.message, keyOpen: err instanceof SshError && err.why === "key-open", asks: err instanceof SshError ? shown(err.asks) : null };
    } finally {
      await master?.end();
    }
  }
  private remember(f: ServerFields, asks: Shown): void {
    this.seen.set(`${f.host}:${f.port} ${asks.fingerprint}`, asks.line);
  }

  async connect(id: string): Promise<Server> {
    await this.master(id, true).catch((err: unknown) => {
      if (!(err instanceof AppError)) throw err;
    });
    return this.get(id);
  }
  /** The user compared it. */
  async trust(id: string, fingerprint: string): Promise<Server> {
    const { fields } = this.row(id);
    const line = this.seen.get(`${fields.host}:${fields.port} ${fingerprint}`);
    if (!line) throw new AppError("conflict", "The server shows another fingerprint by now. Connect again and compare it once more.");
    this.deps.db.prepare("UPDATE servers SET host_key = ? WHERE id = ?").run(line, id);
    return this.connect(id);
  }

  /** The open connection; made when there is none. `anew` = the user asked for it, so a last failure doesn't count. */
  master(id: string, anew = false): Promise<Master> {
    const { fields, hasSecret, hostKey } = this.row(id);
    let l = this.live.get(id);
    if (l?.master && !l.master.over) return Promise.resolve(l.master);
    if (l?.connecting) return l.connecting;
    // One who was asked something first has to answer it.
    if (l?.asks && !anew) return Promise.reject(new AppError("conflict", "This server shows a fingerprint you have not said yes to. Connect on the page Servers first."));
    if (this.closed) return Promise.reject(new AppError("conflict", "The app is closing."));
    l = { ...fresh(), state: "connecting" };
    this.live.set(id, l);
    const mine = l;
    mine.connecting = (async () => {
      try {
        const secret = hasSecret ? await this.deps.secrets.get(keychainName(id)) : null;
        if (hasSecret && secret === null) throw new SshError("other", `The saved password is not in ${KEPT_IN} any more. Type it again in the settings of this server.`);
        const master = await this.reach(id, mine, fields, secret, hostKey);
        Object.assign(mine, { state: "on", master, at: new Date().toISOString() });
        void master.gone.then(() => {
          if (mine.master !== master) return;
          Object.assign(mine, { master: null, sftp: null, password: null });
          this.tunnels.closeAll(serverPlace(id));
          if (mine.state === "on") Object.assign(mine, { state: "lost", problem: "The connection was lost. The server restarted, or the network was gone. What ran in its terminals may have ended.", at: null });
          this.tell();
        });
        return master;
      } catch (err) {
        const e = err instanceof SshError ? err : null;
        if (e?.asks) this.remember(fields, e.asks);
        Object.assign(mine, { state: "off", problem: mine.stop.signal.aborted || e?.asks ? null : err instanceof AppError ? err.message : "The connection did not work. Try again.", keyOpen: e?.why === "key-open", asks: e?.asks ?? null });
        throw err;
      } finally {
        mine.connecting = null;
        this.tell();
      }
    })();
    mine.connecting.catch(() => {});
    this.tell();
    return mine.connecting;
  }

  /**
   * The last address first. At home and in the office the router gives another one now and then: when the server does not
   * answer there, or somebody else does, it is looked for in the network by the key it showed.
   */
  private async reach(id: string, l: Live, f: ServerFields, secret: string | null, hostKey: string | null): Promise<Master> {
    const { signal } = l.stop;
    const connect = (host: string) => this.deps.ssh.connect({ ...f, host }, secret, hostKey, signal);
    // ssh of this computer may go over another server, so a knock from here says nothing.
    if (hostKey === null || f.signIn === "computer" || !this.lan.near(f.host)) return connect(f.host);
    let first: unknown = null;
    if (await this.lan.knock(f, 2_500)) {
      try {
        return await connect(f.host);
      } catch (err) {
        if (!(err instanceof SshError && err.asks)) throw err;
        first = err;
      }
    }
    if (signal.aborted) throw new SshError("other", "Stopped.");
    l.note = first === null ? `It does not answer at ${f.host}. Looking for it in your network…` : `Another computer has the address ${f.host} now. Looking for it in your network…`;
    this.tell();
    const host = await this.lan.find(hostKey, f.port);
    l.note = null;
    if (signal.aborted) throw new SshError("other", "Stopped.");
    if (host === null || host === f.host) throw first ?? new SshError("other", `${f.name} does not answer at ${f.host}, and it is not at another address in your network. Check that it is on and in the same network as this computer.`);
    const master = await connect(host);
    // Changed meanwhile in the form: then that counts.
    const now = this.row(id).fields;
    if (now.host === f.host) this.deps.db.prepare("UPDATE servers SET fields_json = ? WHERE id = ?").run(JSON.stringify({ ...now, host, name: now.name === f.host ? host : now.name }), id);
    l.note = `It has a new address: ${host}, before ${f.host}.`;
    return master;
  }

  /** Who takes ssh in the network. Two that ask at once share the answer. */
  scan(): Promise<FoundServer[]> {
    this.scanning ??= this.lan.look(this.list().map((s) => ({ id: s.id, host: s.fields.host, port: s.fields.port, key: this.row(s.id).hostKey }))).finally(() => (this.scanning = null));
    return this.scanning;
  }
  savedHere(): ServerMethods["servers.saved"]["result"] {
    const used = new Map<string, string[]>();
    for (const { fields: f } of this.list()) if (f.key !== null) used.set(f.key, [...(used.get(f.key) ?? []), f.name]);
    return { hosts: savedHosts(), keys: savedKeys(used) };
  }

  async disconnect(id: string): Promise<Server> {
    const l = this.live.get(id);
    if (l) {
      l.stop.abort();
      this.transfers.stopAll(id);
      await l.connecting?.catch(() => {});
      this.tunnels.closeAll(serverPlace(id));
      Object.assign(l, { state: "off", problem: null, note: null, at: null, asks: null, password: null });
      this.logs.endAll(serverPlace(id));
      await this.deps.terminals.closeOf(serverPlace(id));
      await l.master?.end();
      this.tell();
    }
    return this.get(id);
  }

  async terminal({ id, folder, cols, rows }: Params<"servers.terminal">): Result<"servers.terminal"> {
    const there = folder === null ? [] : [`cd ${quoted(checkPath(folder))}; exec "\${SHELL:-/bin/sh}" -l`];
    const [command, args] = (await this.master(id)).args(["-tt"], ...there);
    return this.deps.terminals.start(serverPlace(id), { command, args, cols, rows });
  }

  // ---------- what runs there ----------

  /** Several pages that look at once ask the server once. */
  async overview(id: string): Promise<ServerOverview> {
    const master = await this.master(id);
    const l = this.live.get(id)!;
    return (l.looking ??= (async () => {
      const mark = `@@${randomBytes(12).toString("hex")}@@`;
      const r = await master.run("sh", { input: script(mark, l.admin), timeoutMs: 45_000, maxBytes: 16 * 1024 * 1024 });
      const found = readOverview(r.stdout, mark);
      if (found === null) throw new AppError("conflict", master.over ? "The connection to the server was lost. Connect again." : "This server does not say what runs on it. That only works on Linux; files, terminal and commands work here too.");
      l.admin = found.admin;
      return found.overview;
    })().finally(() => (l.looking = null)));
  }
  async about(id: string, given: ServerThing): Promise<string> {
    const r = await (await this.master(id)).run(asSelf(aboutLine(checkThing(given))), { timeoutMs: 20_000, maxBytes: 2 * 1024 * 1024 });
    return masked(plainText(r.stdout).trim());
  }
  async watchLog({ id, thing }: Params<"servers.logs">): Result<"servers.logs"> {
    const { child, stop } = (await this.master(id)).follow(asSelf(logsLine(checkThing(thing), null)));
    const logId = this.logs.start(serverPlace(id), child, stop, (given, code) => { const said = given.replace(/^@@z7.*\n/, ""); return sessionProblem(said) ?? (/permission denied|not seeing messages|insufficient permissions/i.test(said) ? "Your user may not read this log on the server. Add it to the group “systemd-journal” or “docker” there." : code === 0 || code === null || said.trim() === "" ? "" : "The log ended. The program it belongs to may be gone."); });
    return { logId };
  }
  /** For an agent: the last lines, once. */
  async lastLogs(id: string, given: ServerThing, lines: number, signal?: AbortSignal): Promise<string> {
    const r = await (await this.master(id)).runToEnd(asSelf(logsLine(checkThing(given), lines)), { ...(signal && { signal }), timeoutMs: 30_000, maxBytes: 4 * 1024 * 1024 });
    return plainText(r.stdout || r.stderr);
  }

  /** Tries as the user is, then as the administrator. `asks` = sudo wants a password, and that is for the user to type. */
  private async change(id: string, line: string, needsAdmin: boolean, password: string | null): Promise<{ asks: "password" | "again" } | { asks: null; code: number | null; stdout: string; stderr: string; problem: string | null; lost: boolean }> {
    const master = await this.master(id);
    const l = this.live.get(id)!;
    const run = (command: string, input = "") => master.run(command, { input, timeoutMs: 90_000 });
    if (l.admin === null) await this.overview(id);
    const word = password ?? l.password;
    const r = needsAdmin && l.admin === "free" ? await run(asAdmin(line, false)) : needsAdmin && l.admin === "password" && word !== null ? await run(asAdmin(line, true), `${word}\n`) : await run(asSelf(line));
    let problem = r.code === 0 ? null : actionProblem(r.stderr, r.code);
    // Its own processes and containers one may stop without being the administrator; the rest asks for the password.
    const refused = r.code !== 0 && needsAdmin && l.admin === "password" && word === null && (problem === null || /may not do this/.test(problem));
    if (refused || (r.code !== 0 && problem === null)) {
      if (l.admin !== "password") problem = "Your user may not do this on the server. Sign in as an administrator, or ask who runs the server.";
      else {
        l.password = null;
        return { asks: word === null ? "password" : "again" };
      }
    }
    if (password !== null && r.code === 0) l.password = password;
    return { asks: null, code: r.code, stdout: r.stdout, stderr: r.stderr, problem, lost: master.over };
  }
  async operate(id: string, given: ServerThing, what: ServerDo, password: string | null, /** Null = an agent, which writes it down itself. */ by: "you" | null = "you"): Promise<{ asks: null | "password" | "again" }> {
    const thing = checkThing(given);
    const { line, needsAdmin } = actionLine(thing, what);
    const from = Date.now();
    const r = await this.change(id, line, needsAdmin, password);
    if (r.asks !== null) return r;
    const label = "id" in thing ? (thing.kind === "container" ? `container ${thing.id}` : thing.kind === "pm2" ? `pm2 app ${thing.id}` : thing.id.replace(/\.service$/, "")) : `${thing.name} (process ${thing.pid})`;
    if (by !== null) this.commands.add({ by, place: serverPlace(id), name: this.row(id).fields.name, command: `${{ start: "Start", stop: "Stop", restart: "Restart", boot: "Start at boot:", noboot: "Not at boot:", end: "End", kill: "End at once:" }[what]} ${label}`, code: r.code, ms: Date.now() - from });
    if (r.code !== 0) throw new AppError("conflict", r.lost ? LOST : (r.problem ?? "The server could not do this."));
    return { asks: null };
  }

  async openPort({ id, host, port, name }: Params<"servers.openPort">): Result<"servers.openPort"> {
    checkPort(host, port);
    // Reached from the server itself: what listens everywhere listens there too.
    const at = /^(0\.0\.0\.0|::|\*)$/.test(host) ? "localhost" : host;
    const t = await this.tunnels.open(serverPlace(id), `${at}:${port}`, name, async () => {
      const master = await this.master(id);
      return { lead: (theirs) => leadThrough(theirs, master, at, port) };
    });
    this.tell();
    return t;
  }
  closePort(id: string): void {
    this.tunnels.close(id);
    this.tell();
  }

  /** Only names, to pick a key. Folders that begin with a dot are where keys are. */
  keyFiles(path: string | null): { path: string; parent: string | null; folders: string[]; files: string[] } {
    const usual = join(homedir(), ".ssh");
    const at = resolve(path === null ? (statSync(usual, { throwIfNoEntry: false })?.isDirectory() ? usual : homedir()) : keyPath(path));
    let found: Dirent[];
    try {
      found = readdirSync(at, { withFileTypes: true });
    } catch {
      throw new AppError("not_found", "This folder can't be opened. It is gone, or macOS doesn't let the app in. Choose another one.");
    }
    const names = found.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 3_000);
    return { path: at, parent: dirname(at) === at ? null : dirname(at), folders: names.filter((e) => e.isDirectory()).map((e) => e.name), files: names.filter((e) => (e.isFile() || e.isSymbolicLink()) && !/\.pub$|^known_hosts|^(config|authorized_keys|\.DS_Store)$/.test(e.name)).map((e) => e.name) };
  }
  /** Taken out of whatever goes to an agent. */
  async secretsOf(id: string): Promise<string[]> {
    const saved = this.row(id).hasSecret ? await this.deps.secrets.get(keychainName(id)) : null;
    return [saved, this.live.get(id)?.password].filter((s): s is string => !!s);
  }

  // ---------- files ----------

  private async files(id: string): Promise<Sftp> {
    const master = await this.master(id);
    const l = this.live.get(id)!;
    const now = await l.sftp?.catch(() => null);
    if (now && !now.over) return now;
    const opened = (l.sftp = Sftp.open(master));
    opened.catch(() => {
      if (l.sftp === opened) l.sftp = null;
    });
    return opened;
  }
  async folder({ id, path }: Params<"servers.folder">): Result<"servers.folder"> {
    return listFolder(await this.files(id), path);
  }
  async readFile({ id, path }: Params<"servers.readFile">): Result<"servers.readFile"> {
    return readText(await this.files(id), path);
  }
  async writeFile({ id, path, text, sha, over }: Params<"servers.writeFile">): Result<"servers.writeFile"> {
    return writeText(await this.files(id), path, text, sha, over);
  }
  /** Of an agent: `text` as a whole file, new or in place of the old one. */
  async putFile(id: string, path: string, text: string): Promise<void> {
    await writeText(await this.files(id), path, text, null, true);
  }
  async doFiles(id: string, task: FileTask): Promise<void> {
    await doFiles(await this.files(id), await this.master(id), task);
  }

  run({ ids, command }: Params<"servers.run">): string {
    return this.commands.start([...new Set(ids)].map((id) => ({ id, name: this.row(id).fields.name, line: () => this.master(id) })), command);
  }

  // ---------- clusters ----------

  async listClusters(): Promise<Cluster[]> {
    const all = await this.clusters.list();
    const on = this.access.all();
    return all.map((c) => ({ ...c, agents: on.get(clusterPlace(c.context)) ?? this.access.of("") }));
  }
  async forgetCluster(context: string): Promise<void> {
    await this.clusters.forget(context);
    this.access.forget(clusterPlace(context));
    this.closeCluster(context);
  }
  private closeCluster(context: string): void {
    this.logs.endAll(clusterPlace(context));
    this.tunnels.closeAll(clusterPlace(context));
    void this.deps.terminals.closeOf(clusterPlace(context));
  }
  /** Runs it, and it is in the history whether it worked or not. */
  private async noted(context: string, command: string, work: () => Promise<string>): Promise<void> {
    const from = Date.now();
    const note = (p: Pick<Past, "command" | "code" | "result">) => this.commands.add({ by: "you", place: clusterPlace(context), name: readName(context).name, ms: Date.now() - from, ...p });
    try {
      note({ command: await work(), code: 0 });
    } catch (err) {
      note({ command, code: 1, result: err instanceof AppError ? err.message : null });
      throw err;
    }
  }
  act(p: Params<"cluster.act">): Promise<void> {
    return this.noted(p.context, `${p.task.do} ${p.type} ${p.name}${p.namespace === null ? "" : ` in ${p.namespace}`}`, () => this.clusters.act(p));
  }
  apply(p: Params<"cluster.apply">): Promise<void> {
    return this.noted(p.context, `Change the YAML of ${p.type} ${p.name}${p.namespace === null ? "" : ` in ${p.namespace}`}`, () => this.clusters.apply(p));
  }
  async clusterLogs(p: Params<"cluster.logs">): Result<"cluster.logs"> {
    const { running, why } = await this.clusters.logs(p);
    return { logId: this.logs.start(clusterPlace(p.context), running.child, () => running.kill("SIGTERM"), why) };
  }
  async clusterShell(p: Params<"cluster.shell">): Result<"cluster.shell"> {
    return this.deps.terminals.start(clusterPlace(p.context), { ...(await this.clusters.shell(p)), cols: p.cols, rows: p.rows });
  }
  async openClusterPort(p: Params<"cluster.openPort">): Result<"cluster.openPort"> {
    let id = "";
    const t = await this.tunnels.open(clusterPlace(p.context), `${p.type} ${p.name}, port ${p.port}${p.namespace === null ? "" : ` (${p.namespace})`}`, p.name, async () => {
      const forward = await this.clusters.forward(p, () => this.closePort(id));
      return { lead: (theirs) => forward.lead(theirs, theirs), close: () => void forward.close() };
    });
    id = t.id;
    this.tell();
    return t;
  }
}
