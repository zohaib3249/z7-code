import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type { DbFields, DbMay, DbRun } from "../../../../shared/database.ts";
import { openDb } from "../../db.ts";
import { Changes } from "../../lib/changes.ts";
import { MemorySecrets } from "../../lib/keychain.ts";
import { tempHome } from "../../test/tempHome.ts";
import { Databases } from "../databases.ts";
import type { FinderDeps } from "../find/finder.ts";
import type { Kube } from "../kube/kube.ts";

const BIN = process.env.Z7_TEST_POSTGRES ?? "/Library/PostgreSQL/16/bin";
export const NO_POSTGRES = existsSync(join(BIN, "initdb")) ? false : "Postgres is not on this computer";
/** Path of a `mysqld` that was unpacked somewhere; there is none in most places. */
const MYSQLD = process.env.Z7_TEST_MYSQL ?? "";
export const NO_MYSQL = existsSync(MYSQLD) ? false : "Set Z7_TEST_MYSQL to a mysqld to run these";
export const PASSWORD = "pass'w\"ord\\ü";

const freePort = () => new Promise<number>((resolve) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });
const over = (child: ChildProcess) => new Promise<void>((done) => (child.exitCode !== null || child.signalCode !== null ? done() : child.once("exit", () => done())));
async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; !ready(); i += 1) {
    if (i > 600) throw new Error("the throwaway database did not start");
    await new Promise((r) => setTimeout(r, 50));
  }
}

export interface Server {
  port: number;
  stop(): Promise<void>;
  /** What it wrote down. */
  log(): string;
}

/** A Postgres of its own, on a port of its own. `only` = like a managed one: it takes nobody without encryption. */
export async function throwawayPostgres(encrypted: "never" | "offered" | "only" = "never"): Promise<Server> {
  const home = tempHome();
  const data = join(home.dir, "data");
  const word = join(home.dir, "word");
  writeFileSync(word, PASSWORD);
  execFileSync(join(BIN, "initdb"), ["-D", data, "-U", "boss", "--auth=scram-sha-256", `--pwfile=${word}`, "-E", "UTF8", "--locale=C", "--no-sync"], { stdio: "ignore" });
  if (encrypted !== "never") {
    execFileSync("/usr/bin/openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=database.test", "-keyout", join(data, "server.key"), "-out", join(data, "server.crt")], { stdio: "ignore" });
    chmodSync(join(data, "server.key"), 0o600);
  }
  if (encrypted === "only") writeFileSync(join(data, "pg_hba.conf"), "hostssl all all all scram-sha-256\n");
  const port = await freePort();
  const child = spawn(join(BIN, "postgres"), ["-D", data, "-p", String(port), "-c", "listen_addresses=127.0.0.1", "-c", "unix_socket_directories=", "-c", "fsync=off", "-c", "log_statement=all", "-c", "max_connections=30", ...(encrypted === "never" ? [] : ["-c", "ssl=on"])], { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  child.stderr!.on("data", (d) => (log += d));
  const end = () => child.kill("SIGINT");
  process.once("exit", end);
  await until(() => log.includes("ready to accept connections"));
  return { port, log: () => log, stop: async () => { end(); await over(child); process.off("exit", end); home.cleanup(); } };
}

export async function throwawayMysql(): Promise<Server> {
  const home = tempHome();
  const data = join(home.dir, "data");
  const base = join(MYSQLD, "../..");
  execFileSync(MYSQLD, ["--no-defaults", `--basedir=${base}`, `--datadir=${data}`, "--initialize-insecure"], { stdio: "ignore" });
  const first = join(home.dir, "first.sql");
  writeFileSync(first, `ALTER USER 'root'@'localhost' IDENTIFIED BY '${PASSWORD.replaceAll("\\", "\\\\").replaceAll("'", "''")}';\n`);
  const port = await freePort();
  const child = spawn(MYSQLD, ["--no-defaults", `--basedir=${base}`, `--datadir=${data}`, `--port=${port}`, "--bind-address=127.0.0.1", `--socket=${join(home.dir, "s")}`, "--mysqlx=OFF", `--init-file=${first}`, "--innodb-flush-log-at-trx-commit=0", `--secure-file-priv=${home.dir}`], { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  child.stderr!.on("data", (d) => (log += d));
  const end = () => child.kill("SIGKILL");
  process.once("exit", end);
  await until(() => /ready for connections/.test(log));
  return { port, log: () => log, stop: async () => { end(); await over(child); process.off("exit", end); home.cleanup(); } };
}

const typed = (value: string) => ({ from: "typed" as const, value });
export const form = (patch: Partial<DbFields>): DbFields => ({ name: "Test", kind: "sqlite", stage: "local", may: "ask", way: { by: "direct" }, file: null, host: null, port: null, user: null, password: null, database: null, encrypt: "no", ...patch });
export const pgForm = (port: number, may: DbMay = "ask", patch: Partial<DbFields> = {}) => form({ kind: "postgres", may, host: typed("127.0.0.1"), port: typed(String(port)), user: typed("boss"), password: typed(PASSWORD), database: typed("postgres"), ...patch });
export const myForm = (port: number, may: DbMay = "ask", patch: Partial<DbFields> = {}) => form({ kind: "mysql", may, host: typed("127.0.0.1"), port: typed(String(port)), user: typed("root"), password: typed(PASSWORD), encrypt: "yes", ...patch });

/** The app's side without the rest of the app. */
/** `answer` may be a function of what Claude is asked. */
export function newApp(answer: unknown = { answer: "ok", sql: null }, kube?: Kube, find?: Omit<FinderDeps, "connections">) {
  const home = tempHome();
  const downloads = join(home.dir, "Downloads");
  mkdirSync(downloads);
  const db = openDb(":memory:");
  const secrets = new MemorySecrets();
  const asked: string[] = [];
  const jobs = { asker: () => async (input: { prompt: string }) => (asked.push(input.prompt), typeof answer === "function" ? (answer as (prompt: string) => unknown)(input.prompt) : answer) };
  const dbs = new Databases({ db, secrets, changes: new Changes(), jobs: jobs as never, downloads, ...(kube === undefined ? {} : { kube }), ...(find === undefined ? {} : { find }) });
  return {
    home: home.dir,
    downloads,
    db,
    secrets,
    dbs,
    asked,
    /** Runs to the end, also through "running". */
    async run(id: string, sql: string, { yes = null as string | null, tab = "tab", limit = 500, database = null as string | null } = {}): Promise<DbRun> {
      const first = await dbs.runs.start({ id, database, tab, sql, yes, limit });
      let state: DbRun = first;
      while (state.state === "running") state = await dbs.runs.wait(first.runId);
      return state;
    },
    /** A question to Claude, until its answer is whole. */
    async tell(id: string, text: string, { talk = "talk", sql = null as string | null, error = null as string | null } = {}) {
      let told = dbs.talks.start({ id, database: null, talk, text, sql, error });
      while (!told.done) told = await dbs.talks.wait(told.askId, told.version);
      return told;
    },
    /** The same with a yes to whatever it asks. */
    async sure(id: string, sql: string, more: { tab?: string; database?: string | null } = {}) {
      const asks = await this.run(id, sql, more);
      const done = asks.state === "asks" ? await this.run(id, sql, { ...more, yes: asks.token }) : asks;
      if (done.state !== "ended") throw new Error(`${done.state}: ${sql}`);
      const wrong = done.parts.find((p) => p.kind === "error");
      if (wrong) throw new Error(`${sql.slice(0, 200)}: ${wrong.kind === "error" ? wrong.message : ""}`);
      return done;
    },
    async rows(id: string, sql: string, more: { tab?: string; database?: string | null; limit?: number } = {}) {
      const done = await this.run(id, sql, more);
      const part = done.state === "ended" ? done.parts.at(-1) : undefined;
      if (part?.kind !== "rows") throw new Error(`no rows: ${JSON.stringify(done).slice(0, 500)}`);
      return part.result.rows;
    },
    async close() {
      await dbs.close();
      db.close();
      home.cleanup();
    },
  };
}
export type App = ReturnType<typeof newApp>;
export const messageOf = (run: DbRun): string => (run.state === "ended" ? run.parts.map((p) => (p.kind === "error" ? `${p.message} ${p.hint ?? ""}` : "")).join("\n") : run.state === "refused" ? run.message : run.state);
