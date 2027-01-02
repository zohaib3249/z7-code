import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { homedir, networkInterfaces } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DbConnection, DbFields, DbFound, DbGiven, DbKind } from "../../../../shared/database.ts";
import { AppError } from "../../lib/errors.ts";
import { type Around, type Container, type Containers, type Listening, realAround } from "./around.ts";
import { readEnv } from "./envFile.ts";
import { databasesIn, type Said } from "./said.ts";
import { isIn, isTooBig, readStart, realOf, walk } from "./walk.ts";

/** Of the first look, all of it together. */
const HERE_MS = 1_900;
const SQLITE_MS = 1_500;
const FILES_MS = 20_000;
const MAX_FILE = 256 * 1024;
const MAX_ENV_FILES = 500;
const MAX_ROWS = 300;
const MAX_OPEN = 8;
/** A page that was closed does not say so. */
const FORGET_MS = 30 * 60_000;

const PORTS: Record<DbKind, number> = { postgres: 5432, mysql: 3306, sqlserver: 1433, sqlite: 0 };
const NAMES: Record<DbKind, string> = { postgres: "PostgreSQL", mysql: "MySQL", sqlserver: "SQL Server", sqlite: "SQLite" };
const LITE = /\.(?:db|db3|sqlite|sqlite3)$/i;
/** `.env`, `.env.local`, `shop.env`; no code, and not the keys other tools lock these files with. */
const isEnv = (name: string) => /^\.env$|^\.env[._-].+|^[^.].*\.env$/i.test(name) && !/\.(?:js|ts|mjs|cjs|json|ya?ml|py|rb|go|php|sh|md|sw[a-p]|keys|vault|zip|gz)$/i.test(name);
const isExample = (name: string) => /example|sample|template|tmpl|\bdist\b|default|dummy/i.test(name);

/** By the name of a program or an image. */
const kindOfName = (name: string): DbKind | null => (/postgres(?!t)|postgis|timescale|pgvector|pgbouncer/i.test(name) ? "postgres" : /mysqld?\b|mariadb|percona/i.test(name) ? "mysql" : /mssql|sqlservr|azure-sql-edge/i.test(name) ? "sqlserver" : null);
const IS_DOCKER = /docker|orbstack|vpnkit|limactl|colima|podman|rancher|gvproxy/i;
const IS_TUNNEL = /^(?:ssh|autossh|kubectl|kubefwd|tsh|plink|cloudflared|boundary|session-manager|aws|k9s|cloud[-_]sql)/i;
/** Names Docker gives this computer. */
const FROM_DOCKER = /^(?:host|gateway)\.docker\.internal$|^host\.containers\.internal$/i;

const no = (text: string) => new AppError("bad_request", text);
const GONE = new AppError("not_found", "The app no longer has what it found, because the window was open for long or the app was started again. Close the window, open it again and choose the database once more.");

/** Where a password is, never what it is. `print` tells whether all that was said there is still the same, `word` only the password. */
type Secret = { print: string; word: string } & ({ from: "file"; path: string; text: string; name: string } | { from: "container"; id: string; kind: DbKind; name: string });
/** One place where a database was seen. */
interface Seen {
  kind: DbKind;
  host: string | null;
  port: number | null;
  user: string | null;
  database: string | null;
  file: string | null;
  encrypt: DbFields["encrypt"] | null;
  place: DbFound["place"];
  secret: Secret | null;
  from: DbFound["from"][number];
  notes: string[];
  /** The lowest comes first: what a file says holds a sign-in, what only runs here does not. */
  rank: (typeof RANK)[keyof typeof RANK];
  container: Container | null;
  server: boolean;
}
const RANK = { file: 0, running: 1, lite: 2, example: 3 } as const;
interface Find {
  used: number;
  key: Buffer;
  here: Promise<string[]> | null;
  seen: Map<string, Seen>;
  ids: Map<string, string>;
  listening: Listening[];
  kinds: Map<number, DbKind>;
  containers: Containers;
  reading: AbortController | null;
  stop: AbortController;
}

export interface FinderDeps {
  around?: Around;
  /** The repos and folders the app knows. */
  folders?: () => string[];
  /** The app's own folder and the agents' copies. */
  leaveOut?: () => string[];
  connections: () => DbConnection[];
}

/** Finds databases to add. Connects to none: what it finds goes into the form, and the user goes on from there. */
export class Finder {
  private readonly deps: FinderDeps;
  private readonly around: Around;
  private readonly finds = new Map<string, Find>();

  constructor(deps: FinderDeps) {
    this.deps = deps;
    this.around = deps.around ?? realAround;
  }

  private open(findId: string): Find {
    this.tidy();
    let find = this.finds.get(findId);
    if (!find) {
      if (this.finds.size >= MAX_OPEN) this.end([...this.finds].sort((a, b) => a[1].used - b[1].used)[0]![0]);
      find = { used: 0, key: randomBytes(32), here: null, seen: new Map(), ids: new Map(), listening: [], kinds: new Map(), containers: "missing", reading: null, stop: new AbortController() };
      this.finds.set(findId, find);
    }
    find.used = Date.now();
    return find;
  }
  private tidy(now = Date.now()): void {
    for (const [id, find] of this.finds) if (now - find.used > FORGET_MS) this.end(id);
  }
  end(findId: string): void {
    const find = this.finds.get(findId);
    find?.stop.abort();
    find?.reading?.abort();
    this.finds.delete(findId);
  }
  close(): void {
    for (const id of [...this.finds.keys()]) this.end(id);
  }

  // ---------- what runs here ----------

  async here(findId: string): Promise<{ found: DbFound[]; notes: string[] }> {
    const find = this.open(findId);
    find.here ??= this.lookHere(find);
    const notes = await find.here;
    return { found: this.list(find), notes };
  }

  private async lookHere(find: Find): Promise<string[]> {
    const signal = AbortSignal.any([find.stop.signal, AbortSignal.timeout(HERE_MS)]);
    const notes: string[] = [];
    const containers = this.around.containers(signal);
    const sockets = this.around.sockets();
    const [listening, docker, lite] = await Promise.all([
      this.around.listening(signal).then(async (all) => {
        // A database that another user of this computer runs is not in the list, so the usual places are asked too.
        const more = [...this.around.usual, ...sockets.map((s) => s.port)].filter((port) => !all?.some((l) => l.port === port));
        await this.greet(find, [...(all ?? []), ...[...new Set(more)].map((port) => ({ host: "127.0.0.1", port, program: null }))], containers, signal);
        return all;
      }),
      containers,
      this.lookForFiles(signal),
    ]);
    find.containers = docker;
    find.listening = [...(listening ?? [])];
    for (const port of find.kinds.keys()) if (!find.listening.some((l) => l.port === port)) find.listening.push({ host: "127.0.0.1", port, program: null });
    if (listening === null) notes.push("The app could not see which programs run on this computer, so it only tried the usual ports.");
    if (docker === "off") notes.push("Docker isn’t running, so its databases are not shown.");
    if (docker === "slow") notes.push("Docker did not answer in time, so its databases may be missing. Close this window and open it again to look once more.");
    for (const { host, port, program } of find.listening) {
      const kind = find.kinds.get(port);
      if (!kind) continue;
      const container = containerAt(docker, port);
      const tunnel = !container && program !== null && IS_TUNNEL.test(program);
      this.see(find, { ...NOTHING, kind, host, port, place: tunnel ? "tunnel" : "here", from: { text: container ? `Docker, ${container.name}` : program && !IS_DOCKER.test(program) ? `Running here (${program})` : "Running here", path: null, example: false }, rank: RANK.running, container, server: true, notes: tunnel ? [tunnelNote(program!)] : [] });
    }
    for (const { folder, port } of sockets) {
      if (find.kinds.has(port) || (await this.around.hello(folder, port, signal)) !== "postgres") continue;
      this.see(find, { ...NOTHING, kind: "postgres", host: folder, port, from: { text: "Running here, without a network port", path: null, example: false }, rank: RANK.running, server: true });
    }
    for (const f of lite.files) this.see(find, { ...NOTHING, kind: "sqlite", file: f.path, from: { text: f.text, path: f.path, example: false }, rank: RANK.lite });
    if (lite.cut) notes.push("There are more folders than the app could look through quickly, so a SQLite file may be missing. Pick it yourself under “Kind: SQLite”.");
    return notes;
  }

  /** Asks each port that may be a database what it is. */
  private async greet(find: Find, listening: readonly Listening[], containers: Promise<Containers>, signal: AbortSignal): Promise<void> {
    await each(listening, 16, async ({ host, port, program }) => {
      const byProgram = program === null ? null : kindOfName(program);
      // The other door of MySQL, for its own programs.
      if (byProgram === "mysql" && port === 33_060) return;
      let named = byProgram;
      let maybe = program === null || byProgram !== null || this.around.usual.includes(port) || IS_TUNNEL.test(program);
      if (program === null || IS_DOCKER.test(program) || IS_TUNNEL.test(program)) {
        const container = containerAt(await containers, port);
        const inside = container?.ports.find((p) => p.outside === port)?.inside;
        named ??= container ? kindOfName(container.image) : null;
        if (container) maybe = Object.values(PORTS).includes(inside!) || named !== null;
        if (named !== null && inside !== PORTS[named]) named = null;
      }
      if (!maybe) return;
      // MySQL counts everybody who comes and leaves without signing in, so it isn't asked when its name says enough.
      const kind = named === "mysql" ? named : await this.around.hello(host, port, signal);
      if (kind !== null) find.kinds.set(port, kind);
    });
  }

  private async lookForFiles(signal: AbortSignal): Promise<{ files: { path: string; text: string }[]; cut: boolean }> {
    const found = await walk(this.folders(), this.deps.leaveOut?.() ?? [], (name) => LITE.test(name), { depth: 5, folders: 8_000, files: 60, until: Date.now() + SQLITE_MS }, signal);
    const files: { path: string; text: string }[] = [];
    for (const f of found.files) if (await isLite(f.path)) files.push({ path: f.path, text: shortOf(f) });
    return { files, cut: found.cut };
  }
  /** The nearest root first, so a file is named by its repo. */
  private folders(): string[] {
    const all = [...new Set((this.deps.folders?.() ?? []).map((f) => realOf(f)).filter((f): f is string => f !== null))];
    return all.sort((a, b) => Number(all.some((o) => o !== a && isIn(o, a))) - Number(all.some((o) => o !== b && isIn(o, b))) || a.length - b.length);
  }

  // ---------- .env files ----------

  async inFiles(findId: string, folder: string | null): Promise<{ found: DbFound[]; notes: string[]; files: number }> {
    const roots = folder === null ? this.folders() : [this.pick(folder)];
    const find = this.open(findId);
    find.reading?.abort();
    const stop = (find.reading = new AbortController());
    // Where a name inside Docker leads to is known only after that.
    find.here ??= this.lookHere(find);
    await find.here;
    // What stood there before may be gone by now.
    for (const [key, { from, rank }] of find.seen) if (isFromFile(rank) && roots.some((r) => isIn(from.path!, r))) find.seen.delete(key);
    const notes: string[] = [];
    const usable = roots.filter((r) => !isTooBig(r));
    if (folder === null && usable.length === 0) notes.push(roots.length === 0 ? "The app knows no repos yet. Pick a folder to look in." : "The folder of your repos is your whole home folder, and the app does not look through all of that. Pick a smaller one.");
    const out = await walk(usable, this.deps.leaveOut?.() ?? [], isEnv, { depth: 6, folders: 30_000, files: MAX_ENV_FILES, until: Date.now() + FILES_MS }, stop.signal);
    let files = 0;
    let [large, unread] = [0, 0];
    for (const f of out.files) {
      if (stop.signal.aborted) break;
      const read = await readStart(f.path, MAX_FILE);
      if (read === null) unread += 1;
      else if (!read.whole) large += 1;
      else {
        files += 1;
        for (const said of databasesIn(readEnv(read.data.toString("utf8")))) await this.seeSaid(find, said, f);
      }
      // A long list keeps nobody else waiting.
      if (files % 20 === 0) await new Promise((r) => setImmediate(r));
    }
    // Each says its own port, usual or not.
    const local = [...find.seen.values()].flatMap((s) => (isFromFile(s.rank) && s.port !== null && (s.place === "here" || s.place === "tunnel") && !find.kinds.has(s.port) ? [[s.port, s.host!] as const] : []));
    await each([...new Map(local)].slice(0, 100), 16, async ([port, host]) => {
      const kind = await this.around.hello(host, port, stop.signal);
      if (kind !== null) find.kinds.set(port, kind);
    });
    if (stop.signal.aborted) notes.push("Stopped. This is what was found until then.");
    else if (out.cut) notes.push("There was more than the app looks through at once. If one is missing, pick the folder it is in.");
    if (out.closed || unread > 0) notes.push("Some folders or files can’t be opened by the app, so they were left out.");
    if (large > 0) notes.push(large === 1 ? "One file is too large to be a list of settings, so it was left out." : `${large} files are too large to be lists of settings, so they were left out.`);
    if (find.reading === stop) find.reading = null;
    const found = this.list(find);
    if (found.length === MAX_ROWS) notes.push(`Only the first ${MAX_ROWS} are shown. Pick one folder to see the others.`);
    return { found, notes, files };
  }
  stop(findId: string): void {
    this.finds.get(findId)?.reading?.abort();
  }

  private pick(folder: string): string {
    const path = folder.trim().replace(/^~(?=\/|$)/, homedir());
    const real = isAbsolute(path) ? realOf(path) : null;
    if (real === null) throw new AppError("not_found", "There is no such folder. Choose another one.");
    if (isTooBig(real)) throw no("That is your whole home folder or more, and the app does not look through all of it. Choose the folder of one project.");
    if ((this.deps.leaveOut?.() ?? []).some((p) => isIn(real, realOf(p) ?? p))) throw no("The app keeps its own files and the agents’ copies there. Choose the folder of your own project.");
    return real;
  }

  private async seeSaid(find: Find, said: Said, f: { root: string; at: string; path: string }): Promise<void> {
    const name = basename(f.at);
    const text = `${shortOf(f)}, ${said.name}`;
    const from = { text, path: f.path, example: isExample(name) };
    const rank = from.example ? RANK.example : RANK.file;
    const notes = said.part ? ["A part of it is set somewhere else, not in this file. Fill in what is missing."] : [];
    if (said.kind === "sqlite") {
      const file = await liteAt(said.file!, dirname(f.at));
      if (file !== null) this.see(find, { ...NOTHING, kind: "sqlite", file, from, rank, notes });
      return;
    }
    const at = this.placeOf(find, said, dirname(f.at));
    const kind = said.sure ? said.kind : (find.kinds.get(at.port) ?? said.kind);
    if (!said.sure && !find.kinds.has(at.port)) notes.push(`The file doesn’t say which kind of database it is. ${NAMES[kind]} is a guess.`);
    const secret: Secret | null = said.password === null ? null : { from: "file", path: f.path, text: shortOf(f), name: said.name, ...this.prints(find, said) };
    this.see(find, { ...NOTHING, kind, host: at.host, port: at.port, user: said.user, database: said.database, encrypt: said.encrypt, place: at.place, secret, from, rank, notes: [...at.notes, ...notes] });
  }

  /** Where it is, seen from this computer. */
  private placeOf(find: Find, said: Said, folder: string): { host: string; port: number; place: DbFound["place"]; notes: string[] } {
    const port = said.port ?? PORTS[said.kind];
    const here = (at: number, note?: string) => {
      const one = find.listening.find((l) => l.port === at);
      const tunnel = one?.program && IS_TUNNEL.test(one.program) && !containerAt(find.containers, at) ? one.program : null;
      return { host: one?.host === "::1" ? "::1" : "127.0.0.1", port: at, place: tunnel ? ("tunnel" as const) : ("here" as const), notes: [...(note ? [note] : []), ...(tunnel ? [tunnelNote(tunnel)] : [])] };
    };
    const { host } = said;
    const docker = Array.isArray(find.containers) ? find.containers : [];
    const near = docker.filter((c) => c.folder !== null && isIn(realOf(folder) ?? folder, realOf(c.folder) ?? c.folder));
    const outsideOf = (c: Container) => c.ports.find((p) => p.inside === port)?.outside ?? c.ports.find((p) => p.inside === PORTS[said.kind])?.outside;
    if (host === null) {
      const own = near.filter((c) => kindOfName(c.image) === said.kind);
      const at = own.length === 1 ? outsideOf(own[0]!) : undefined;
      return at === undefined ? here(port, "The file doesn’t say where it runs, so the address is a guess.") : here(at, `The file doesn’t say where it runs. This is the container ${own[0]!.name}.`);
    }
    if (FROM_DOCKER.test(host)) return here(port, `${host} is what Docker calls this computer.`);
    if (isHere(host)) return here(port);
    if (/^[a-z0-9_-]+$/i.test(host)) {
      const match = [...near.filter((c) => c.service === host), ...docker.filter((c) => c.name === host)];
      const one = match[0];
      const at = one && outsideOf(one);
      if (at !== undefined) return here(at, `Inside Docker it is called ${host}, port ${port}. From this computer it is port ${at}.`);
      return { host, port, place: "docker", notes: [one ? `${host} is only known inside Docker, and its port can’t be reached from this computer. Open the port in your Docker setup first.` : `${host} is most likely a name inside Docker. From this computer it has another address, often 127.0.0.1.`] };
    }
    return { host: host.toLowerCase(), port, place: "away", notes: [] };
  }

  // ---------- the sign-in of a container ----------

  async signIn(findId: string, id: string): Promise<{ found: DbFound[]; id: string }> {
    const find = this.known(findId);
    const [key, seen] = this.byId(find, id);
    if (!seen.container) throw GONE;
    const said = await this.fromContainer(seen.container.id, seen.kind);
    if (said === null) throw new AppError("not_found", "This container does not say how to sign in, or it is gone. Type the user and password.");
    const next: Seen = { ...seen, user: said.user, database: said.database, secret: said.password === null ? null : { from: "container", id: seen.container.id, kind: seen.kind, name: seen.container.name, ...this.prints(find, said) }, server: false };
    // It stays at its place in the list.
    find.seen = new Map([...find.seen].map(([k, s]) => (k === key ? [`${k}\nsigned in`, next] : [k, s])));
    return { found: this.list(find), id: this.idOf(find, keyOf(next)) };
  }
  private async fromContainer(id: string, kind: DbKind): Promise<Said | null> {
    const env = await this.around.startedWith(id);
    if (env === null) return null;
    const vars = new Map(env.map((line) => [line.slice(0, line.indexOf("=")), { text: line.slice(line.indexOf("=") + 1), part: false }]));
    // Its own rules: the user of Postgres is "postgres" when nothing is said.
    if (kind === "postgres" && !vars.has("POSTGRES_USER") && vars.has("POSTGRES_PASSWORD")) vars.set("POSTGRES_USER", { text: "postgres", part: false });
    if (kind === "mysql" && !vars.has("MYSQL_USER") && vars.has("MYSQL_ROOT_PASSWORD")) vars.set("MYSQL_USER", { text: "root", part: false }).set("MYSQL_PASSWORD", vars.get("MYSQL_ROOT_PASSWORD")!);
    if (kind === "mysql" && !vars.has("MARIADB_USER") && vars.has("MARIADB_ROOT_PASSWORD")) vars.set("MARIADB_USER", { text: "root", part: false }).set("MARIADB_PASSWORD", vars.get("MARIADB_ROOT_PASSWORD")!);
    const said = databasesIn(vars).find((s) => s.kind === kind) ?? null;
    return said && kind === "postgres" ? { ...said, database: said.database ?? said.user } : said;
  }

  // ---------- passwords ----------

  /** The fields as they are used: with the password, read again from where it was found. */
  async withPassword(given: DbGiven): Promise<DbFields> {
    const { password } = given;
    if (password?.from !== "found") return given as DbFields;
    const value = await this.passwordOf(String(password.id));
    return { ...given, password: { from: "typed", value } };
  }
  private async passwordOf(id: string): Promise<string> {
    for (const find of this.finds.values()) {
      const key = [...find.ids].find(([, i]) => i === id)?.[0];
      const secret = key === undefined ? undefined : this.merged(find).get(key)?.find((s) => s.secret)?.secret;
      if (!secret) continue;
      find.used = Date.now();
      const said = secret.from === "container" ? await this.fromContainer(secret.id, secret.kind) : await this.fromFile(secret.path, secret.name);
      if (said !== null && said.password !== null && this.prints(find, said).print === secret.print) return said.password;
      const [what, again] = secret.from === "container" ? [`The container ${secret.name}`, "Close this window, open it again and choose it once more"] : [secret.text, "Look in the .env files again"];
      throw new AppError("conflict", `${what} was changed or is gone since the app looked, so its password was not used. ${again}, or type the password.`);
    }
    throw GONE;
  }
  private async fromFile(path: string, name: string): Promise<Said | null> {
    const read = await readStart(path, MAX_FILE);
    return read?.whole ? (databasesIn(readEnv(read.data.toString("utf8"))).find((s) => s.name === name) ?? null) : null;
  }
  private prints(find: Find, s: Said): Pick<Secret, "print" | "word"> {
    const of = (what: unknown) => createHmac("sha256", find.key).update(JSON.stringify(what)).digest("hex");
    return { print: of([s.kind, s.host, s.port, s.user, s.database, s.password]), word: of(s.password) };
  }

  // ---------- the list ----------

  private known(findId: string): Find {
    const find = this.finds.get(findId);
    if (!find) throw GONE;
    find.used = Date.now();
    return find;
  }
  private byId(find: Find, id: string): [string, Seen] {
    for (const [key, seen] of find.seen) if (find.ids.get(keyOf(seen)) === id) return [key, seen];
    throw GONE;
  }
  private see(find: Find, seen: Seen): void {
    if (find.stop.signal.aborted) return;
    find.seen.set(`${keyOf(seen)}\n${seen.from.text}\n${seen.from.path ?? ""}`, seen);
  }
  private idOf(find: Find, key: string): string {
    const id = find.ids.get(key) ?? randomUUID();
    find.ids.set(key, id);
    return id;
  }
  /** The same database from several places, the best place first. */
  private merged(find: Find): Map<string, Seen[]> {
    const all = new Map<string, Seen[]>();
    for (const seen of [...find.seen.values()].sort((a, b) => a.rank - b.rank)) {
      const key = keyOf(seen);
      const known = all.get(key);
      if (known) known.push(seen);
      else all.set(key, [seen]);
    }
    return all;
  }

  private isRunning(find: Find, { kind, host, port, place }: Seen): boolean | null {
    if (kind === "sqlite" || place === "away" || place === "docker") return null;
    return host!.startsWith("/") || find.kinds.get(port!) === kind;
  }
  private list(find: Find): DbFound[] {
    const saved = this.deps.connections();
    const rows: DbFound[] = [];
    // Two repos may have folders of the same name: then it is said where they are.
    const paths = new Map<string, string | null>();
    const twice = new Set<string>();
    for (const { from } of find.seen.values()) {
      if (paths.has(from.text) && paths.get(from.text) !== from.path) twice.add(from.text);
      paths.set(from.text, from.path);
    }
    for (const [key, seen] of this.merged(find)) {
      if (rows.length >= MAX_ROWS) break;
      const first = seen[0]!;
      const secrets = seen.flatMap((s) => (s.secret ? [s] : []));
      const notes = [...new Set(seen.flatMap((s) => s.notes))];
      if (secrets.some((s) => s.secret!.word !== secrets[0]!.secret!.word)) notes.push(`These places have different passwords. The one from ${secrets[0]!.from.text} is used.`);
      rows.push({
        id: this.idOf(find, key),
        kind: first.kind,
        host: first.host,
        port: first.port,
        user: first.user,
        database: first.database,
        file: first.file,
        encrypt: seen.find((s) => s.encrypt !== null)?.encrypt ?? null,
        password: secrets.length > 0 ? "found" : first.container && first.server ? "container" : null,
        from: seen.map((s) => named(s.from, twice)),
        place: first.place,
        running: this.isRunning(find, first),
        added: addedAs(first, saved),
        notes,
      });
    }
    return rows;
  }
}

const NOTHING: Omit<Seen, "kind" | "from" | "rank"> = { host: null, port: null, user: null, database: null, file: null, encrypt: null, place: "here", secret: null, notes: [], container: null, server: false };
const isFromFile = (rank: Seen["rank"]) => rank === RANK.file || rank === RANK.example;
const tunnelNote = (program: string) => `${program} leads to a database on another computer, so what you change here is changed there.`;
const containerAt = (containers: Containers, port: number): Container | null => (Array.isArray(containers) ? (containers.find((c) => c.ports.some((p) => p.outside === port)) ?? null) : null);

/** The same database has the same key, wherever it was found. */
function keyOf(s: Pick<Seen, "kind" | "host" | "port" | "user" | "database" | "file" | "server">): string {
  if (s.kind === "sqlite") return `sqlite ${s.file}`;
  return JSON.stringify([s.kind, s.host === null || isHere(s.host) ? "here" : s.host.toLowerCase(), s.port, s.user, s.database ?? (s.server ? null : s.kind === "postgres" ? s.user : null)]);
}
function isHere(host: string): boolean {
  if (/^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0|::1|::)$|\.localhost$/i.test(host)) return true;
  return Object.values(networkInterfaces()).some((all) => all?.some((a) => a.address === host));
}

function addedAs(s: Seen, saved: readonly DbConnection[]): string | null {
  for (const { fields: f } of saved) {
    if (f.kind !== s.kind) continue;
    if (s.kind === "sqlite") {
      if (f.file !== null && (realOf(f.file) ?? f.file) === s.file) return f.name;
      continue;
    }
    if (f.way.by !== "direct") continue;
    const text = (v: DbFields["host"]) => (v?.from === "typed" ? v.value : null);
    const at = { host: text(f.host), port: Number(text(f.port) ?? PORTS[f.kind]), user: text(f.user), database: text(f.database) };
    const same = (a: Seen | typeof at) => keyOf({ kind: s.kind, file: null, server: false, host: a.host, port: a.port, user: s.server ? null : a.user, database: s.server ? null : a.database });
    if (same(at) === same(s)) return f.name;
  }
  return null;
}

/** "ecom-be/.env" */
const shortOf = (f: { root: string; at?: string; path: string }) => join(basename(f.root), relative(f.root, f.at ?? f.path));
function named(from: DbFound["from"][number], twice: ReadonlySet<string>): DbFound["from"][number] {
  if (from.path === null || !twice.has(from.text)) return from;
  const [home, comma] = [homedir(), from.text.lastIndexOf(", ")];
  return { ...from, text: `${from.path.startsWith(`${home}${sep}`) ? `~${from.path.slice(home.length)}` : from.path}${comma < 0 ? "" : from.text.slice(comma)}` };
}

async function isLite(path: string): Promise<boolean> {
  return (await readStart(path, 16))?.data.toString("latin1") === "SQLite format 3\0";
}
/** Each tool counts from another folder, and writes a whole path with one line more or less. */
async function liteAt(written: string, folder: string): Promise<string | null> {
  const [, lines = "", rest = ""] = /^(\/*)(.*)$/s.exec(written)!;
  const near = [resolve(folder, rest), resolve(folder, "prisma", rest)];
  const tries = lines.length === 1 || lines.length > 3 ? [`/${rest}`] : lines.length === 3 ? [...near, `/${rest}`] : near;
  for (const one of tries) {
    const real = realOf(one);
    if (real !== null && (await isLite(real))) return real;
  }
  return null;
}

async function each<T>(items: readonly T[], atOnce: number, work: (item: T) => Promise<void>): Promise<void> {
  const left = [...items];
  await Promise.all(Array.from({ length: Math.min(atOnce, left.length) }, async () => {
    for (let one = left.shift(); one !== undefined; one = left.shift()) await work(one);
  }));
}
