import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { isAbsolute } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DbConnection, DbFields, DbAbout, DbShown, DbKind, DbValue } from "../../../shared/database.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { Secrets } from "../lib/keychain.ts";
import { hasFence, isLocked } from "../lib/lock.ts";
import { dial, isRemote } from "./dial.ts";
import { type Address, DbError, type Driver, type Session } from "./driver.ts";
import { hostAndPort } from "./kube/address.ts";
import type { Kube, Tunnel } from "./kube/kube.ts";
import { LocalPort } from "./kube/localPort.ts";
import { KubeError } from "./kube/problems.ts";
import { mysql } from "./kinds/mysql.ts";
import { postgres } from "./kinds/postgres.ts";
import { sqlite } from "./kinds/sqlite.ts";
import { sqlserver } from "./kinds/sqlserver.ts";
import { checkContext, checkName, checkNamespace, checkVariable } from "./kube/names.ts";
import { failureOf } from "./plain.ts";
import { Steps, withoutAddresses } from "./steps.ts";

export const DRIVERS: Record<DbKind, Driver> = { postgres, mysql, sqlite, sqlserver };

/** Of one connection, those of the tabs and the app's own together. */
const MAX_SESSIONS = 8;
const IDLE_MS = 10 * 60_000;
/** One with an open transaction holds rows that others wait for. */
const IDLE_OPEN_MS = 60 * 60_000;
const LOOK_MS = 30_000;

interface Held {
  key: string;
  database: string | null;
  session: Session;
  used: number;
  /** Uses that run or wait, one after the other. */
  turns: number;
  last: Promise<unknown>;
  wasOpen: boolean;
}
interface Live {
  state: DbConnection["state"];
  problem: string | null;
  version: string | null;
  at: string | null;
  notes: string[];
  asks: string | null;
  steps: Steps;
  port: LocalPort | null;
  /** Of the database, as the pod knows it. */
  host: string | null;
  address: Address | null;
  /** Where it went the last time it was tried, never with a password. */
  went: Pick<DbAbout, "host" | "port" | "user" | "database" | "pod" | "container"> | null;
  tunnel: Tunnel | null;
  secrets: string[];
  held: Map<string, Held>;
  opening: Map<string, Promise<Held>>;
  connecting: Promise<void> | null;
  stop: AbortController;
}
/** What a session is for: a tab, or the app's own questions. */
export type Seat = { tab: string; /** Its session refuses changes, whatever the connection may do. */ onlyRead?: true } | "own";

const fresh = (tell?: () => void): Live => ({ steps: new Steps(tell), port: null, host: null, state: "off", problem: null, version: null, at: null, notes: [], asks: null, address: null, went: null, tunnel: null, secrets: [], held: new Map(), opening: new Map(), connecting: null, stop: new AbortController() });
const keychainName = (id: string) => `database:${id}`;
const no = (text: string) => new AppError("bad_request", text);
const NOT_THERE = new AppError("not_found", "This connection is not there any more. Choose another one.");

/** The saved connections and the open sessions of each. */
export class Connections {
  readonly kube: Kube;
  private readonly db: DatabaseSync;
  private readonly secrets: Secrets;
  private readonly changes: Changes;
  private readonly live = new Map<string, Live>();
  /** Tabs whose open transaction is gone, until they are told. */
  private readonly undone = new Map<string, string>();
  private readonly timer: NodeJS.Timeout;
  private closed = false;

  constructor(db: DatabaseSync, secrets: Secrets, changes: Changes, kube: Kube) {
    this.db = db;
    this.secrets = secrets;
    this.changes = changes;
    this.kube = kube;
    this.timer = setInterval(() => void this.tidy(), LOOK_MS).unref();
  }

  list(): DbConnection[] {
    const rows = this.db.prepare("SELECT id FROM db_connections ORDER BY created_at, rowid").all() as { id: string }[];
    return rows.map((r) => this.get(r.id));
  }
  get(id: string): DbConnection {
    const { fields, hasPassword, failed } = this.row(id);
    const live = this.live.get(id);
    return { id, fields, hasPassword, state: live?.state ?? "off", problem: live?.problem ?? null, version: live?.version ?? null, at: live?.at ?? null, steps: live?.steps.list ?? [], failed, port: live?.port?.port ?? null, asks: live?.asks ?? null, notes: live?.notes ?? [] };
  }
  fields(id: string): DbFields {
    return this.row(id).fields;
  }
  /** For the page about it. The password is in none of it. */
  about(id: string): DbAbout {
    const { fields } = this.row(id);
    const live = this.live.get(id);
    const at = live?.tunnel?.place;
    const sessions = [...(live?.held.values() ?? [])].map((h) => ({ tab: h.key.startsWith("tab:") ? h.key.slice(4) : null, database: h.database ?? live?.went?.database ?? null, state: h.turns > 0 ? ("working" as const) : h.wasOpen ? ("open" as const) : ("idle" as const) }));
    const { host = null, port = null, user = null, database = null, pod = null, container = null } = live?.went ?? {};
    return { host, port, user, database, pod: at?.pod ?? pod, container: at ? at.container : container, encrypted: live?.address && fields.kind !== "sqlite" ? live.address.encrypt !== "no" : null, sessions };
  }
  driver(id: string): Driver {
    return DRIVERS[this.fields(id).kind];
  }
  private row(id: string): { fields: DbFields; hasPassword: boolean; helperOk: boolean; localPort: number | null; failed: DbConnection["failed"] } {
    const row = this.db.prepare("SELECT fields_json, has_password, helper_ok, local_port, last_failure_json FROM db_connections WHERE id = ?").get(id) as { fields_json: string; has_password: number; helper_ok: number; local_port: number | null; last_failure_json: string | null } | undefined;
    if (!row) throw NOT_THERE;
    return { fields: JSON.parse(row.fields_json) as DbFields, hasPassword: row.has_password === 1, helperOk: row.helper_ok === 1, localPort: row.local_port, failed: row.last_failure_json === null ? null : (JSON.parse(row.last_failure_json) as DbConnection["failed"]) };
  }

  async save(id: string | null, given: DbFields): Promise<DbConnection> {
    const fields = checkFields(given);
    const at = id ?? randomUUID();
    const before = id === null ? null : this.row(id);
    let hasPassword = false;
    const typed = fields.password?.from === "typed" ? fields.password.value : undefined;
    if (typeof typed === "string" && typed !== "") {
      await this.secrets.set(keychainName(at), typed);
      hasPassword = true;
    } else if (typed === null) hasPassword = before?.hasPassword ?? false;
    else if (before?.hasPassword) await this.secrets.remove(keychainName(at));
    const kept: DbFields = { ...fields, password: fields.password?.from === "pod" ? fields.password : hasPassword ? { from: "typed", value: null } : null, ...(before?.fields.shown && { shown: before.fields.shown }), ...(before?.fields.claude && samePlace(before.fields, fields) && { claude: true }) };
    if (before) {
      await this.disconnect(at);
      this.db.prepare("UPDATE db_connections SET fields_json = ?, has_password = ?, last_failure_json = NULL WHERE id = ?").run(JSON.stringify(kept), Number(hasPassword), at);
      // The yes was for the pods of the way it had.
      if (JSON.stringify(before.fields.way) !== JSON.stringify(kept.way)) this.db.prepare("UPDATE db_connections SET helper_ok = 0 WHERE id = ?").run(at);
    } else this.db.prepare("INSERT INTO db_connections (id, fields_json, has_password, created_at) VALUES (?, ?, ?, ?)").run(at, JSON.stringify(kept), Number(hasPassword), new Date().toISOString());
    this.changes.tell("databases");
    return this.get(at);
  }

  /** What the tree shows. It stays connected. */
  show(id: string, change: (now: DbShown) => DbShown): void {
    const { fields } = this.row(id);
    this.db.prepare("UPDATE db_connections SET fields_json = ? WHERE id = ?").run(JSON.stringify({ ...fields, shown: change(fields.shown ?? {}) }), id);
    this.changes.tell("databases");
  }

  /** Whether Claude may read rows here; kept until the user takes it back. */
  claudeMay(id: string, may: boolean): void {
    const { claude: _, ...fields } = this.row(id).fields;
    this.db.prepare("UPDATE db_connections SET fields_json = ? WHERE id = ?").run(JSON.stringify({ ...fields, ...(may && { claude: true }) }), id);
    this.changes.tell("databases");
  }

  async remove(id: string): Promise<void> {
    this.row(id);
    await this.disconnect(id);
    // First the password: without its row nobody would find it again.
    await this.secrets.remove(keychainName(id));
    this.db.prepare("DELETE FROM db_past WHERE connection_id = ?").run(id);
    this.db.prepare("UPDATE db_saved SET connection_id = NULL WHERE connection_id = ?").run(id);
    this.db.prepare("DELETE FROM db_connections WHERE id = ?").run(id);
    this.live.delete(id);
    this.changes.tell("databases");
  }

  /** Connects once with what stands in the form. */
  async try(id: string | null, given: DbFields, yes = false): Promise<{ ok: boolean; message: string; version: string | null; asks: boolean; steps: DbConnection["steps"] }> {
    const secrets: string[] = [];
    const steps = new Steps();
    const driver = DRIVERS[given.kind];
    let tunnel: Tunnel | null = null;
    let session: Session | undefined;
    try {
      const fields = checkFields(given);
      const found = await this.address(fields, id, secrets, new AbortController().signal, yes || (id !== null && this.row(id).helperOk), steps);
      tunnel = found.tunnel;
      if (tunnel) steps.go("login");
      const reached = await reach(driver, found.address, fields, tunnel);
      session = reached.session;
      const version = await driver.catalog.version(session);
      steps.done();
      return { ok: true, steps: steps.list, message: [`Connected to ${version}.`, ...reached.notes].join(" "), version, asks: false };
    } catch (err) {
      steps.fail(err instanceof KubeError ? err.why : null);
      return { ok: false, steps: steps.list, message: failureOf(given.kind, driver?.name ?? "The database", err, secrets).message, version: null, asks: err instanceof KubeError && err.why === "ask" };
    } finally {
      await session?.close();
      await tunnel?.close();
    }
  }

  /** Where it is and how to sign in. What was read on the way there is told to `secrets` first, so that no error shows it. */
  private async address(fields: DbFields, id: string | null, secrets: string[], signal: AbortSignal, helperOk: boolean, steps: Steps): Promise<{ address: Address; tunnel: Tunnel | null }> {
    const { kind, way } = fields;
    // How it is encrypted is settled when it connects.
    const base = { encrypt: "yes" as const, onlyRead: fields.may === "read", file: fields.file };
    if (kind === "sqlite") return { tunnel: null, address: { ...base, host: "", port: 0, user: null, password: null, database: null, serverName: "" } };
    let password: string | null = null;
    if (fields.password?.from === "typed") password = fields.password.value ?? (id === null ? null : await this.secrets.get(keychainName(id)));
    if (password) secrets.push(password, encodeURIComponent(password));
    const nameFor = (name: string | null) => (name === null || isIP(name) !== 0 ? "" : name);
    if (way.by === "direct") {
      const text = (v: DbValue | null) => (v?.from === "typed" && v.value.trim() !== "" ? v.value.trim() : null);
      // "db.example.com:5433" says the port too.
      const place = hostAndPort(text(fields.host) ?? "127.0.0.1");
      const host = place.host ?? "127.0.0.1";
      return { tunnel: null, address: { ...base, host, port: place.port ?? Number(text(fields.port) ?? DRIVERS[kind].port), user: text(fields.user), password, database: text(fields.database), serverName: nameFor(host) } };
    }
    const tunnel = await this.kube.open({ way, kind, host: fields.host, port: fields.port, user: fields.user, password: fields.password as DbValue | null, database: fields.database, mayHelp: helperOk || fields.stage !== "prod", onStep: (step) => steps.go(step) }, signal);
    const { values } = tunnel;
    if (values.password) secrets.push(values.password, encodeURIComponent(values.password));
    try {
      if (values.kind !== null && values.kind !== kind) throw no(`The address in the pod is for ${DRIVERS[values.kind].name}, and this connection is set to ${DRIVERS[kind].name}. Change the kind of database in its settings.`);
      if (fields.encrypt === "checked" && tunnel.serverName === null) throw no("The certificate can't be checked, because the real name of the database is not known here. Fill in the host in the connection's settings, or choose Automatic under Encrypted.");
    } catch (err) {
      await tunnel.close();
      throw err;
    }
    return { tunnel, address: { ...base, host: tunnel.host, port: tunnel.port, user: values.user, password: values.password ?? password, database: values.database, serverName: nameFor(tunnel.serverName), tunnel } };
  }

  /** `yes` = to what it asks (`asks`), kept from then on. */
  async connect(id: string, yes = false): Promise<DbConnection> {
    if (yes) this.db.prepare("UPDATE db_connections SET helper_ok = 1 WHERE id = ?").run(id);
    const { fields, helperOk, localPort } = this.row(id);
    const known = this.live.get(id);
    if (known?.connecting) {
      await known.connecting.catch(() => {});
      // The tree and the page may ask at once: one try is enough for both.
      if (!yes) return this.get(id);
    }
    if (this.live.get(id)?.state === "on") return this.get(id);
    if (this.closed) throw new AppError("busy", "The app is closing.");
    const live = fresh(() => this.changes.tell("databases"));
    this.live.set(id, live);
    live.state = "connecting";
    const driver = DRIVERS[fields.kind];
    live.connecting = (async () => {
      try {
        const { address, tunnel } = await this.address(fields, id, live.secrets, live.stop.signal, helperOk, live.steps);
        live.tunnel = tunnel;
        live.host = tunnel?.values.host ?? null;
        live.went = wentTo(fields, address, tunnel, live.secrets);
        tunnel?.onLost((message) => {
          this.keepFailure(id, live, withoutAddresses(message, [live.host]));
          void this.drop(id, live, message);
        });
        if (tunnel) live.steps.go("login");
        const reached = await reach(driver, address, fields, tunnel, live.stop.signal);
        live.address = reached.address;
        live.notes = reached.notes;
        live.held.set("own:", { key: "own:", database: null, session: reached.session, used: Date.now(), turns: 0, last: Promise.resolve(), wasOpen: false });
        await this.use(id, "own", null, async (s) => {
          live.version = await driver.catalog.version(s);
        }, live);
        if (live.stop.signal.aborted) throw no("Stopped.");
        live.steps.done();
        if (fields.openPort === true && tunnel) await this.openPort(id, live, tunnel, localPort);
        this.db.prepare("UPDATE db_connections SET last_failure_json = NULL WHERE id = ?").run(id);
        live.state = "on";
        live.at = new Date().toISOString();
      } catch (err) {
        const { message } = failureOf(fields.kind, driver.name, err, live.secrets);
        const asks = err instanceof KubeError && err.why === "ask";
        if (!live.stop.signal.aborted && !asks) {
          live.steps.fail(err instanceof KubeError ? err.why : null);
          const typed = fields.host?.from === "typed" ? fields.host.value : null;
          this.keepFailure(id, live, withoutAddresses(message, [typed, live.host]));
        }
        await this.drop(id, live, live.stop.signal.aborted || asks ? null : message);
        if (asks) live.asks = message;
        throw new AppError("conflict", message);
      } finally {
        live.connecting = null;
        this.changes.tell("databases");
      }
    })();
    this.changes.tell("databases");
    await live.connecting.catch(() => {});
    return this.get(id);
  }

  private keepFailure(id: string, live: Live, message: string): void {
    this.db.prepare("UPDATE db_connections SET last_failure_json = ? WHERE id = ?").run(JSON.stringify({ at: new Date().toISOString(), step: live.steps.stopped, message }), id);
  }

  /** The database is reached all the same when this does not work. */
  private async openPort(id: string, live: Live, tunnel: Tunnel, before: number | null): Promise<void> {
    if (!hasFence()) return void live.notes.push("The port for other programs like DBeaver opens only on a Mac so far. Work with this database here in Z7 Code.");
    if (!isLocked()) return void live.notes.push("The port for other programs stays closed, because agents are not closed off from this app right now.");
    const port = new LocalPort((theirs) => tunnel.lead(theirs));
    live.port = port;
    const others = (this.db.prepare("SELECT local_port FROM db_connections WHERE id <> ? AND local_port IS NOT NULL").all(id) as { local_port: number }[]).map((r) => r.local_port);
    const now = await port.listen(before, new Set(others));
    if (now === null) {
      live.port = null;
      return void live.notes.push("There is no free port for other programs. Close one of the programs or connections that use one, then connect again.");
    }
    if (before !== null && now !== before) live.notes.push(`Another program uses the port ${before}, so this one is at ${now} from now on. Change it in the programs that connect here.`);
    if (now !== before) this.db.prepare("UPDATE db_connections SET local_port = ? WHERE id = ?").run(now, id);
  }

  async disconnect(id: string): Promise<DbConnection> {
    const live = this.live.get(id);
    if (live) {
      live.stop.abort();
      await live.connecting?.catch(() => {});
      await this.drop(id, live, null);
      this.changes.tell("databases");
    }
    return this.get(id);
  }

  /** Ends its sessions. `problem` null = the user wanted it, or nobody used it. */
  private async drop(id: string, live: Live, problem: string | null): Promise<void> {
    const held = [...live.held.values()];
    live.held.clear();
    for (const h of held) if (h.wasOpen) this.undone.set(h.key, problem === null ? "The connection was closed" : "The connection was lost");
    live.state = problem === null ? "off" : "failed";
    live.problem = problem;
    live.at = null;
    live.notes = [];
    live.asks = null;
    const { tunnel } = live;
    live.tunnel = null;
    live.port?.close();
    live.port = null;
    if (problem === null) live.steps = new Steps();
    // Nothing of the password stays when nobody is connected. `secrets` stays for errors that still come.
    live.address = null;
    await Promise.allSettled(held.map((h) => h.session.close()));
    await tunnel?.close();
    if (this.live.get(id) === live) this.changes.tell("databases");
  }

  /** What no error of this connection may show. */
  hidden(id: string): readonly string[] {
    return this.live.get(id)?.secrets ?? [];
  }

  /**
   * Works on a session, one after the other. `lost` is told when the one of this tab was gone and a new one was made,
   * and what went with it.
   */
  async use<T>(id: string, seat: Seat, database: string | null, work: (s: Session) => Promise<T>, during?: Live, renewed?: (undone: string | null) => void): Promise<T> {
    const driver = this.driver(id);
    let live = during ?? this.live.get(id);
    if (!during && live?.state !== "on") {
      await this.connect(id);
      live = this.live.get(id);
      if (live?.state !== "on") throw new AppError("conflict", live?.asks ?? live?.problem ?? "This connection is closed. Connect again.");
    }
    const key = seat === "own" ? `own:${database ?? ""}` : `tab:${seat.tab}`;
    let held = live!.held.get(key);
    const undone = this.undone.get(key);
    this.undone.delete(key);
    if (undone !== undefined) renewed?.(undone);
    if (held && (held.session.lost || held.database !== database) && held.turns === 0) {
      const { lost } = held.session;
      if (!lost && held.wasOpen) throw no("This tab has an open transaction in another database. Keep it with COMMIT or undo it with ROLLBACK first.");
      live!.held.delete(key);
      if (lost && undone === undefined && !held.session.ended) renewed?.(held.wasOpen ? "The connection was lost" : null);
      await held.session.close();
      held = undefined;
    }
    if (held && held.database !== database) throw new AppError("busy", "This tab is still at work in another database. Wait for it, or stop it.");
    held ??= await this.open(driver, live!, key, database, seat !== "own" && seat.onlyRead === true);
    const mine = held;
    mine.turns += 1;
    const turn = mine.last.then(async () => {
      try {
        return await work(mine.session);
      } finally {
        mine.wasOpen = mine.session.open;
      }
    });
    mine.last = turn.catch(() => {});
    try {
      return await turn;
    } finally {
      mine.turns -= 1;
      mine.used = Date.now();
    }
  }

  private open(driver: Driver, live: Live, key: string, database: string | null, onlyRead: boolean): Promise<Held> {
    let opening = live.opening.get(key);
    if (!opening) {
      opening = (async () => {
        await this.makeRoom(live);
        const session = await driver.connect({ ...live.address!, ...(database === null || driver.kind === "sqlite" ? {} : { database }), ...(onlyRead && { onlyRead }) });
        if (live.address === null) {
          await session.close();
          throw new AppError("conflict", "The connection was closed. Connect again.");
        }
        const held: Held = { key, database, session, used: Date.now(), turns: 0, last: Promise.resolve(), wasOpen: false };
        live.held.set(key, held);
        return held;
      })().finally(() => live.opening.delete(key));
      live.opening.set(key, opening);
    }
    return opening;
  }
  private async makeRoom(live: Live): Promise<void> {
    if (live.held.size + live.opening.size < MAX_SESSIONS) return;
    const free = [...live.held.values()].filter((h) => h.turns === 0 && !h.wasOpen).sort((a, b) => a.used - b.used)[0];
    if (!free) throw new AppError("busy", `This connection has ${MAX_SESSIONS} sessions at work, and more could burden the database. Wait for one, or close a tab.`);
    live.held.delete(free.key);
    await free.session.close();
  }

  /** The session of a tab, when it has one and nothing runs on it. */
  hasTab(id: string, tab: string): boolean {
    const held = this.live.get(id)?.held.get(`tab:${tab}`);
    return held !== undefined && held.turns === 0 && !held.session.lost;
  }
  async closeTab(tab: string): Promise<void> {
    const key = `tab:${tab}`;
    this.undone.delete(key);
    for (const live of this.live.values()) {
      const held = live.held.get(key);
      if (!held) continue;
      live.held.delete(key);
      await held.session.close();
    }
  }
  /** Sessions in this database are in the way of removing or renaming it. */
  async leave(id: string, database: string): Promise<void> {
    const live = this.live.get(id);
    if (!live) return;
    for (const [key, held] of live.held) {
      if ((held.database ?? live.address?.database) !== database) continue;
      if (held.wasOpen || held.turns > 0) throw new AppError("busy", "One of your tabs still works in this database. Close it first.");
      live.held.delete(key);
      await held.session.close();
    }
  }
  /** As the database counts them. */
  own(id: string): Set<string> {
    return new Set([...(this.live.get(id)?.held.values() ?? [])].map((h) => h.session.id).filter((s): s is string => s !== null));
  }

  /** Closes what nobody used for a while. */
  async tidy(now = Date.now()): Promise<void> {
    for (const [id, live] of this.live) {
      if (live.state !== "on") continue;
      for (const [key, held] of live.held) {
        if (held.turns > 0 || (now - held.used < (held.wasOpen ? IDLE_OPEN_MS : IDLE_MS) && !held.session.lost)) continue;
        live.held.delete(key);
        if (held.wasOpen) this.undone.set(key, held.session.lost ? "The connection was lost" : "Nobody used this tab for an hour, so its session was closed");
        await held.session.close();
      }
      // Other programs may be at work through its port.
      if (live.held.size === 0 && live.opening.size === 0 && live.port === null) await this.drop(id, live, null);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    await Promise.allSettled(
      [...this.live].map(async ([id, live]) => {
        live.stop.abort();
        await this.drop(id, live, null);
      }),
    );
    await this.kube.close();
  }
}

/** What the user said yes to was this database with this login. */
const samePlace = (a: DbFields, b: DbFields): boolean => JSON.stringify([a.kind, a.stage, a.way, a.file, a.host, a.port, a.user, a.database]) === JSON.stringify([b.kind, b.stage, b.way, b.file, b.host, b.port, b.user, b.database]);

/** A field that is set to the variable of a password by mistake shows nothing. */
function wentTo(fields: DbFields, address: Address, tunnel: Tunnel | null, secrets: readonly string[]): Live["went"] {
  const { host, port, user, database } = tunnel?.values ?? address;
  const seen = (of: DbValue | null, value: string | null) => (value === null || secrets.includes(value) || (of?.from === "pod" && /PASS|PWD|_PW$|SECRET|TOKEN|KEY/i.test(of.name)) ? null : value);
  return { host: seen(fields.host, host), port, user: seen(fields.user, user), database: seen(fields.database, database), pod: tunnel?.place?.pod ?? null, container: tunnel?.place?.container ?? null };
}

const NOT_ENCRYPTED = "This connection is not encrypted, because the database does not offer it. In a network you don't trust, others could read along.";
/** Signs in for the first time: with or without encryption, and by another way when the first leads nowhere. */
async function reach(driver: Driver, at: Address, { encrypt }: DbFields, tunnel: Tunnel | null, signal?: AbortSignal): Promise<{ session: Session; address: Address; notes: string[] }> {
  for (;;) {
    try {
      const { session, address } = await dial(driver, at, encrypt);
      return { session, address, notes: encrypt === "auto" && address.encrypt === "no" && driver.kind !== "sqlite" && isRemote(at) ? [NOT_ENCRYPTED] : [] };
    } catch (err) {
      // It answered, so the way is fine.
      if (tunnel === null || err instanceof DbError) throw err;
      if (!(await tunnel.another(signal))) throw tunnel.problem ?? err;
    }
  }
}

/** The form as it was sent, checked and without what doesn't belong to its kind. */
export function checkFields(f: DbFields): DbFields {
  if (!DRIVERS[f.kind] || !["local", "dev", "qa", "prod"].includes(f.stage) || !["read", "ask", "change"].includes(f.may) || !["auto", "no", "yes", "checked"].includes(f.encrypt)) throw no("The page sent something the server could not read. Reload the page and try again.");
  const name = String(f.name ?? "").trim();
  if (name === "" || name.length > 100) throw no("Give the connection a name of up to 100 letters.");
  if (f.kind === "sqlite") {
    if (!f.file || !isAbsolute(f.file)) throw no("Choose the file of the database.");
    return { name, kind: f.kind, stage: f.stage, may: f.may, file: f.file, way: { by: "direct" }, host: null, port: null, user: null, password: null, database: null, encrypt: "no" };
  }
  const direct = f.way.by === "direct";
  const value = (v: DbValue | null, max: number): DbValue | null => {
    if (v === null || v === undefined) return null;
    if (v.from === "pod") {
      if (direct) throw no("Values from a pod only work when the connection goes through Kubernetes. Type them, or change how to get there.");
      if (typeof v.name !== "string" || v.name === "" || v.name.length > 300) throw no("Choose which value of the pod to use.");
      return { from: "pod", name: checkVariable(v.name) };
    }
    if (v.from !== "typed" || typeof v.value !== "string" || v.value.length > max) throw no("One of the values is too long. Shorten it.");
    return v.value.trim() === "" ? null : { from: "typed", value: v.value.trim() };
  };
  const host = value(f.host, 300);
  // A whole address would put its password where it is not hidden.
  if (host?.from === "typed" && /[@?\s]|:\/\//.test(host.value)) throw no("Write only the name of the computer here, like db.example.com. User, password and database have fields of their own.");
  if (direct && host === null) throw no("Fill in the host, like localhost.");
  const port = value(f.port, 5);
  if (port?.from === "typed" && !(Number(port.value) >= 1 && Number(port.value) <= 65_535 && /^\d+$/.test(port.value))) throw no("The port is a number from 1 to 65535.");
  const password = f.password?.from === "typed" ? f.password : value(f.password as DbValue | null, 2_000);
  if (password?.from === "typed" && password.value !== null && (typeof password.value !== "string" || password.value.length > 2_000)) throw no("This password is too long.");
  // Only what is known, so nothing else that was sent is kept.
  return { name, kind: f.kind, stage: f.stage, may: f.may, encrypt: f.encrypt, way: wayOf(f.way), file: null, host, port, user: value(f.user, 200), password, database: value(f.database, 200), ...(!direct && f.openPort === true && { openPort: true }) };
}

function wayOf(way: DbFields["way"]): DbFields["way"] {
  if (way.by === "direct") return { by: "direct" };
  const texts = [way.context, way.namespace, way.target?.name, ...(way.container === null ? [] : [way.container])];
  if (way.by !== "kube" || texts.some((t) => typeof t !== "string" || t === "" || t.length > 300) || !["service", "deployment", "statefulset", "pod"].includes(way.target.kind) || !["auto", "forward", "through"].includes(way.how)) throw no("Choose the cluster, the namespace and where the database is reached from.");
  return { by: "kube", context: checkContext(way.context), namespace: checkNamespace(way.namespace), target: { kind: way.target.kind, name: checkName(way.target.name) }, container: way.container, how: way.how };
}
