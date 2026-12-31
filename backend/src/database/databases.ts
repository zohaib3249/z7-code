import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DatabaseMethods, DbCheck, DbGrant, DbLogin, DbNames, DbPart, DbRun, DbTable } from "../../../shared/database.ts";
import type { Jobs } from "../jobs/jobs.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { Secrets } from "../lib/keychain.ts";
import { Connections } from "./connections.ts";
import { Finder, type FinderDeps } from "./find/finder.ts";
import { plainField } from "./csv.ts";
import { type Column, DbError, type Session } from "./driver.ts";
import { csvFile, csvLook, csvRows, ExportFile, filesIn } from "./files.ts";
import { Kept } from "./kept.ts";
import { Kube } from "./kube/kube.ts";
import { outsideBehind } from "./outside.ts";
import { fullName, hidePasswords, param, quote } from "./names.ts";
import { failureOf, plainOf } from "./plain.ts";
import { cellQuery, editsOf, isCounted, keyOf, pageOf } from "./rows.ts";
import { checkOf, inSchema, nameProblem, partOf, Runs } from "./runs.ts";
import { madeBy, shownOf, withDatabase, withRenamed, withSchema } from "./shown.ts";
import { Talks } from "./talks.ts";
import { planOf } from "./tasks.ts";
import { Tokens } from "./tokens.ts";

type P<M extends keyof DatabaseMethods> = DatabaseMethods[M]["params"];
type R<M extends keyof DatabaseMethods> = DatabaseMethods[M]["result"];

const TABLE_MS = 30_000;
const COUNT_MS = 2_000;
const MAX_CELL_TEXT = 20_000_000;
/** Values in one statement: SQL Server takes 2,100, the others over 30,000. */
const MAX_VALUES = { postgres: 30_000, mysql: 30_000, sqlite: 30_000, sqlserver: 2_000 };
const no = (text: string) => new AppError("bad_request", text);
const STOPPED = new AppError("conflict", "Stopped. No file was made.");
const READ_ONLY = "This connection may only read. To change something, open its settings and set it to ask before each change.";

export interface DatabasesDeps {
  db: DatabaseSync;
  secrets: Secrets;
  changes: Changes;
  jobs: Jobs;
  kube?: Kube;
  /** Another folder than Downloads, for tests. */
  downloads?: string;
  /** Where to look for databases to add. */
  find?: Omit<FinderDeps, "connections">;
}

/** Everything behind the Databases page. */
export class Databases {
  readonly connections: Connections;
  readonly runs: Runs;
  readonly kube: Kube;
  readonly finder: Finder;
  readonly tokens = new Tokens();
  readonly talks: Talks;
  private readonly kept: Kept;
  private readonly changes: Changes;
  private readonly downloads: string;
  private readonly tables = new Map<string, { table: DbTable; until: number; looked: boolean }>();
  private readonly exports = new Map<string, () => Promise<void>>();
  /** The database a connection starts with, by its id, once it was looked at. */
  private readonly first = new Map<string, string>();
  private readonly closing = new AbortController();

  constructor({ db, secrets, changes, jobs, kube = new Kube(), downloads = join(homedir(), "Downloads"), find }: DatabasesDeps) {
    this.kube = kube;
    this.changes = changes;
    this.downloads = downloads;
    this.kept = new Kept(db);
    this.connections = new Connections(db, secrets, changes, kube);
    this.finder = new Finder({ ...find, connections: () => this.connections.list() });
    this.runs = new Runs(this.connections, this.tokens, (asks, ran) => {
      this.kept.ran(asks.id, asks.database, ran);
      if (!ran.reads) this.tables.clear();
      if (ran.ok) for (const { what, name } of madeBy(ran.sql, this.connections.fields(asks.id).kind)) this.made(asks.id, asks.database, what, name);
    });
    this.talks = new Talks({ connections: this.connections, runs: this.runs, names: (id, database) => this.names({ id, database }), asker: (signal) => jobs.asker("databases", AbortSignal.any([this.closing.signal, signal])) });
  }
  async close(): Promise<void> {
    this.closing.abort();
    this.finder.close();
    await this.connections.close();
  }

  async save({ id, fields: given }: P<"db.save">) {
    const fields = await this.finder.withPassword(given);
    if (id !== null) (this.tokens.forget(id), this.first.delete(id), this.talks.forget(id));
    this.tables.clear();
    return this.connections.save(id, fields);
  }
  async try({ id, fields, yes }: P<"db.try">): Promise<R<"db.try">> {
    return this.connections.try(id, await this.finder.withPassword(fields), yes);
  }
  async remove({ id }: P<"db.remove">) {
    this.tokens.forget(id);
    this.talks.forget(id);
    await this.connections.remove(id);
  }

  /** The app's own question; what goes wrong is told in plain words. */
  private async own<T>(id: string, database: string | null, work: (s: Session) => Promise<T>): Promise<T> {
    const { kind, name } = this.connections.driver(id);
    try {
      return await this.connections.use(id, "own", database, work);
    } catch (err) {
      throw failureOf(kind, name, err, this.connections.hidden(id));
    }
  }
  private catalog(id: string) {
    return this.connections.driver(id).catalog;
  }

  async databases({ id }: P<"db.databases">): Promise<R<"db.databases">> {
    return { databases: await this.own(id, null, (s) => this.catalog(id).databases(s)) };
  }
  async tree({ id }: P<"db.tree">): Promise<R<"db.tree">> {
    const { all, first } = await this.own(id, null, (s) => this.catalog(id).databaseNames(s));
    return { databases: all, shown: shownOf(this.connections.fields(id).shown?.databases, all, first) };
  }
  show({ id, database, names }: P<"db.show">): void {
    this.connections.show(id, (now) => (database === null ? { ...now, databases: { only: names } } : { ...now, schemas: { ...now.schemas, [database]: { only: names } } }));
  }
  /** What the user makes here is shown at once. */
  private made(id: string, database: string | null, what: "database" | "schema", name: string): void {
    const own = this.connections.fields(id).database;
    const at = database ?? this.first.get(id) ?? (own?.from === "typed" ? own.value : "postgres");
    this.connections.show(id, (now) => (what === "database" ? withDatabase(now, name) : withSchema(now, at, name)));
  }
  private async schemasOf(s: Session, id: string, database: string | null): Promise<{ all: string[]; shown: string[] }> {
    const found = await this.catalog(id).schemaNames?.(s);
    if (!found) return { all: [], shown: [] };
    if (database === null) this.first.set(id, found.database);
    return { all: found.all, shown: shownOf(this.connections.fields(id).shown?.schemas?.[found.database], found.all, found.first) };
  }
  objects({ id, database }: P<"db.objects">): Promise<R<"db.objects">> {
    return this.own(id, database, async (s) => {
      const { all, shown } = await this.schemasOf(s, id, database);
      return { schemas: shown, all, ...(await this.catalog(id).objects(s, shown)) };
    });
  }
  names({ id, database }: P<"db.names">): Promise<DbNames> {
    return this.own(id, database, async (s) => this.catalog(id).names(s, (await this.schemasOf(s, id, database)).shown));
  }
  async table({ id, database, schema, name }: P<"db.table">): Promise<DbTable> {
    const table = await this.own(id, database, (s) => this.catalog(id).table(s, schema, name));
    this.tables.set(JSON.stringify([id, database, schema, name]), { table, until: Date.now() + TABLE_MS, looked: false });
    return table;
  }
  private async tableOf(id: string, database: string | null, schema: string | null, name: string): Promise<DbTable> {
    const known = this.tables.get(JSON.stringify([id, database, schema, name]));
    return known && known.until > Date.now() ? known.table : this.table({ id, database, schema, name });
  }
  async source({ id, database, schema, name, kind }: P<"db.source">): Promise<R<"db.source">> {
    return { text: await this.own(id, database, (s) => this.catalog(id).source(s, schema, name, kind)) };
  }

  async closeTab(tab: string): Promise<void> {
    await this.runs.stopTab(tab);
    await this.connections.closeTab(tab);
  }

  async explain({ id, database, schema, tab, sql }: P<"db.explain">): Promise<R<"db.explain">> {
    const { kind, name, catalog } = this.connections.driver(id);
    const seat = this.connections.hasTab(id, tab) ? { tab } : ("own" as const);
    try {
      const text = await this.connections.use(id, seat, database, async (s) => {
        await s.settle();
        const judged = await this.runs.judge(id, database, sql, s.reads, false);
        const [one] = judged;
        if (one?.verdict.outside && this.connections.fields(id).may === "read") throw no(one.verdict.warning!);
        if (!one || judged.length > 1) throw no("Choose one statement to see its plan.");
        const first = one.statement.words.find((w) => w.text !== "(");
        // `EXPLAIN (ANALYZE) DELETE …` would really run it.
        if (first?.is !== "word" || !["select", "with", "values", "table", "insert", "update", "delete", "merge", "replace"].includes(first.text)) throw no("Only statements that read or change rows have a plan.");
        if (kind === "sqlserver" && (one.verdict.does === "unknown" || one.verdict.does === "structure" || one.verdict.turns)) throw no("Only statements that read or change rows have a plan.");
        // In a transaction of the tab an error would end it.
        if (kind !== "postgres" || s.open) return catalog.explain(s, one.statement.sql);
        await s.begin(true);
        try {
          await inSchema(s, schema, true);
          return await catalog.explain(s, one.statement.sql);
        } finally {
          await s.rollback();
        }
      });
      return { text };
    } catch (err) {
      throw failureOf(kind, name, err, this.connections.hidden(id));
    }
  }

  async rows({ id, database, schema, table: name, ...look }: P<"db.rows">): Promise<R<"db.rows">> {
    const { kind } = this.connections.driver(id);
    const table = await this.tableOf(id, database, schema, name);
    const limit = Math.min(Math.max(1, look.limit), 5_000);
    const page = pageOf(kind, table, { ...look, limit });
    // To look at a view or a foreign table is to run what stands in it.
    const runs = table.kind !== "table";
    if (runs || kind === "postgres") await this.lookBehind(id, database, schema, name);
    const read = async (s: Session) => {
      const [answer] = await s.run(page.sql, { params: page.params, limit, hex: page.key });
      const known = answer!.rows.length + look.from;
      const total = !answer!.more && (answer!.rows.length > 0 || look.from === 0) ? known : await this.count(s, page.count, page.params);
      return { columns: answer!.columns!.map((c) => ({ ...c, type: table.columns.find((t) => t.name === c.name)?.type ?? c.type })), rows: answer!.rows, more: answer!.more, key: page.key, total };
    };
    return this.own(id, database, async (s) => {
      if (kind === "mysql") await s.settle();
      if (!runs) return read(s);
      await s.begin(true);
      try {
        return await read(s);
      } finally {
        if (!s.lost) await s.rollback();
      }
    });
  }
  /** Opening a table in the grid asks nothing, so there it must not reach outside of the database. */
  private async lookBehind(id: string, database: string | null, schema: string | null, name: string): Promise<void> {
    const known = this.tables.get(JSON.stringify([id, database, schema, name]));
    if (known?.looked) return;
    const why = await this.own(id, database, (s) => outsideBehind(this.catalog(id), s, [{ is: "name", text: name, at: 0, end: 0 }]));
    if (why !== null) throw no(`${why} So it isn't opened here. Run it in a query tab of a connection that asks before each change.`);
    if (known) known.looked = true;
  }
  /** Null when there are too many, or counting takes long. */
  private async count(s: Session, sql: string, params: (string | null)[]): Promise<number | null> {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      void s.stop();
    }, COUNT_MS);
    try {
      const [answer] = await s.run(sql, { params, whole: true });
      const n = Number(answer!.rows[0]![0]);
      return isCounted(n) ? n : null;
    } catch (err) {
      if (late) return null;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async cell({ id, database, schema, table: name, key, column }: P<"db.cell">): Promise<R<"db.cell">> {
    const { kind } = this.connections.driver(id);
    const table = await this.tableOf(id, database, schema, name);
    const { sql, params } = cellQuery(kind, table, key, column);
    return this.own(id, database, async (s) => {
      const [answer] = await s.run(sql, { params, whole: true, hex: [column], limit: 2 });
      if (answer!.rows.length === 0) throw new AppError("not_found", "This row is not there any more. Load the table again.");
      const value = answer!.rows[0]![0] as string | null;
      if (value !== null && value.length > MAX_CELL_TEXT) throw no("This value is too big to show. Export the table to get it.");
      return { value };
    });
  }

  /** Two steps for every change that isn't typed in: first what would run, then with the token of that. */
  private async twice(id: string, database: string | null, { yes, typed }: { yes: string | null; typed?: string | undefined }, what: readonly unknown[], checks: DbCheck[], run: () => Promise<DbPart[]>): Promise<DbRun> {
    if (this.connections.fields(id).may === "read") return { state: "refused", checks, message: READ_ONLY };
    const unnamed = nameProblem(this.connections.fields(id), yes, typed);
    if (unnamed !== null) return { state: "refused", checks, message: unnamed };
    const all = [database, ...what];
    if (!this.tokens.take(yes, id, all)) return { state: "asks", checks, token: this.tokens.give(id, all) };
    this.tables.clear();
    const { kind, name } = this.connections.driver(id);
    try {
      return { state: "ended", parts: await run(), stopped: false, open: false };
    } catch (err) {
      const plain = plainOf(kind, name, err, this.connections.hidden(id));
      return { state: "ended", stopped: false, open: false, parts: [{ kind: "error", sql: err instanceof Failed ? err.sql : "", ms: 0, message: err instanceof Failed ? err.message : plain.message, hint: err instanceof Failed ? err.hint : plain.hint, at: null }] };
    } finally {
      this.tables.clear();
    }
  }
  /** All of it, or nothing. */
  private async together(id: string, database: string | null, work: (s: Session) => Promise<DbPart[]>): Promise<DbPart[]> {
    return this.connections.use(id, "own", database, async (s) => {
      await s.settle();
      await s.begin(false);
      try {
        const parts = await work(s);
        await s.commit().catch((err: unknown) => {
          throw s.lost ? new Failed("", "The connection was lost at the last moment. It isn't known whether the changes were kept.", "Load the table again and look before you repeat them.") : err;
        });
        return parts;
      } catch (err) {
        if (!s.lost) await s.rollback().catch(() => s.close());
        throw err;
      }
    });
  }
  private failed(id: string, sql: string, err: unknown, all: boolean): Failed {
    const { kind, name } = this.connections.driver(id);
    const plain = plainOf(kind, name, err, this.connections.hidden(id));
    return new Failed(sql, `${plain.message}${all ? " Nothing was changed." : ""}`, plain.hint);
  }

  async edit({ id, database, schema, table: name, edits, yes, typed }: P<"db.edit">): Promise<DbRun> {
    const { stage } = this.connections.fields(id);
    // As it is now: a key from before could find other rows.
    const table = await this.table({ id, database, schema, name });
    const reads = await this.own(id, database, async (s) => (await s.settle(), s.reads));
    const steps = editsOf(reads, table, edits);
    const gone = edits.filter((e) => e.do === "delete").length;
    const checks = steps.map((step, i) => {
      const removes = edits[i]!.do === "delete" ? (gone === 1 ? "Removes this row." : `Removes one of ${gone} rows.`) : "";
      const blind = step.blind.length === 0 ? "" : `If somebody else changed it meanwhile, that is not noticed for: ${step.blind.slice(0, 10).join(", ")}${step.blind.length > 10 ? ` and ${step.blind.length - 10} more` : ""}.`;
      return checkOf(step.shown, "rows", `${removes} ${blind}`.trim() || null, stage);
    });
    return this.twice(id, database, { yes, typed }, ["edit", schema, name, edits], checks, () =>
      this.together(id, database, async (s) => {
        const parts: DbPart[] = [];
        // All of them first: a change of ours, or a trigger of it, must not be taken for one of somebody else.
        for (const { look, shown } of steps) {
          if (look === null) continue;
          const [now] = await s.run(look.sql, { params: look.params, whole: true, hex: look.was.map((w) => w.name) }).catch((err: unknown) => {
            throw err instanceof DbError && err.lost ? err : this.failed(id, shown, err, true);
          });
          const row = now!.rows[0];
          if (row === undefined) continue;
          const other = look.was.filter((w, i) => row[i] !== w.value).map((w) => w.name);
          if (other.length > 0) throw new Failed(shown, "Nothing was saved: this row was changed meanwhile.", `Changed: ${other.slice(0, 10).join(", ")}. Load the table again, then save once more.`);
        }
        for (const step of steps) {
          const at = performance.now();
          const [answer] = await s.run(step.sql, { params: step.params }).catch((err: unknown) => {
            throw err instanceof DbError && err.lost ? err : this.failed(id, step.shown, err, true);
          });
          if (step.one && answer!.changed !== 1) throw new Failed(step.shown, answer!.changed === 0 ? "This row is not there any more, or its key is another one now. Nothing was changed." : `This would have changed ${answer!.changed} rows instead of one. Nothing was changed.`, "Load the table again and repeat your change.");
          parts.push(partOf(answer!, step.shown, Math.round(performance.now() - at)));
        }
        return parts;
      }),
    );
  }

  async logins({ id }: P<"db.logins">): Promise<{ logins: DbLogin[]; grants: DbGrant[] }> {
    return this.own(id, null, (s) => this.catalog(id).logins(s));
  }
  async sessions({ id }: P<"db.sessions">): Promise<R<"db.sessions">> {
    const own = this.connections.own(id);
    const sessions = await this.own(id, null, (s) => this.catalog(id).sessions(s, own));
    return { sessions: sessions.map((s) => ({ ...s, sql: s.sql === null ? null : hidePasswords(s.sql).slice(0, 5_000) })) };
  }

  async manage({ id, database, task, yes, typed }: P<"db.manage">): Promise<DbRun> {
    const { stage, kind } = this.connections.fields(id);
    const reads = kind === "sqlite" ? ({ kind } as const) : await this.own(id, database, async (s) => (await s.settle(), s.reads));
    const table = task.do === "column.change" ? await this.table({ id, database, schema: task.schema, name: task.table }) : null;
    const roles = task.do === "login.change" && task.memberOf && kind !== "sqlite" ? ((await this.logins({ id })).logins.find((l) => l.name === task.name)?.memberOf ?? []) : [];
    const { steps, together, outside } = planOf(task, reads, { table, roles });
    const checks = (await Promise.all(steps.map(async (step) => ({ step, judged: await this.runs.judge(id, database, step.shown, reads, false) })))).map(({ step, judged }) => {
      const verdict = judged[0]?.verdict;
      const does = task.do === "session.stop" || !verdict || verdict.does === "reads" ? "unknown" : verdict.does;
      const own = task.do === "session.stop" ? (task.whole ? "Ends this session. What it did not keep yet is undone." : "Ends what this session runs now.") : verdict?.does === "unknown" ? null : (verdict?.warning ?? null);
      return checkOf(step.shown, does, own, stage);
    });
    const work = async () => {
      if (outside !== null) await this.connections.leave(id, outside);
      const run = async (s: Session, all: boolean) => {
        const parts: DbPart[] = [];
        for (const step of steps) {
          const at = performance.now();
          const answers = await s.run(step.sql).catch((err: unknown) => {
            const failed = this.failed(id, step.shown, err, all);
            throw parts.length > 0 && !all ? new Failed(step.shown, `${failed.message} What stands before it was done and stays.`, failed.hint) : failed;
          });
          for (const a of answers) {
            if (task.do === "session.stop" && a.columns && a.rows[0]?.[0] !== "t") throw new Failed(step.shown, "This session is not there any more, or it already ended.", "Load the list again.");
            parts.push(a.columns ? { kind: "done", sql: step.shown, ms: Math.round(performance.now() - at), changed: null, notice: null } : partOf(a, step.shown, Math.round(performance.now() - at)));
          }
        }
        return parts;
      };
      if (together && steps.length > 1) return this.together(id, database, (s) => run(s, true));
      // Nobody can remove a database from inside of it.
      const from = outside === null ? database : await this.besides(id, outside);
      return this.connections.use(id, "own", from, async (s) => {
        await s.settle();
        return run(s, false);
      });
    };
    return this.twice(id, database, { yes, typed }, ["manage", task], checks, async () => {
      const parts = await work();
      if (task.do === "database.create" || task.do === "schema.create") this.made(id, database, task.do === "database.create" ? "database" : "schema", task.name);
      if (task.do === "database.rename") this.connections.show(id, (now) => withRenamed(now, task.name, task.to));
      return parts;
    });
  }
  private async besides(id: string, database: string): Promise<string | null> {
    const { kind, database: first } = this.connections.fields(id);
    if (kind === "mysql") return null;
    if (kind === "sqlserver") return "master";
    return database === "postgres" ? (first?.from === "typed" && first.value !== "postgres" ? first.value : "template1") : "postgres";
  }

  async stopExport(exportId: string): Promise<void> {
    await this.exports.get(exportId)?.();
  }
  async export({ id, database, schema, sql, as, exportId }: P<"db.export">): Promise<R<"db.export">> {
    const { kind, name } = this.connections.driver(id);
    const tab = `export:${crypto.randomUUID()}`;
    let file: ExportFile | undefined;
    let stopped = false;
    let session: Session | undefined;
    const stop = async () => {
      stopped = true;
      await session?.stop();
    };
    const goOn = () => {
      if (stopped) throw STOPPED;
    };
    if (exportId !== undefined) this.exports.set(exportId, stop);
    const quit = () => void stop();
    this.closing.signal.addEventListener("abort", quit, { once: true });
    try {
      return await this.connections.use(id, { tab }, database, async (s) => {
        session = s;
        goOn();
        await s.settle();
        const judged = await this.runs.judge(id, database, sql, s.reads);
        if (judged.length !== 1) throw no("Choose one statement to export.");
        const { statement, verdict } = judged[0]!;
        if (verdict.does !== "reads" || verdict.turns) throw no("Only what reads can be exported. This changes something, or it can't be told for sure.");
        await s.begin(true);
        try {
          file = new ExportFile({ folder: this.downloads, title: titleOf(statement.words), as, kind });
          let columns: Column[] = [];
          goOn();
          await inSchema(s, schema, true);
          const [answer] = await s.run(statement.sql, {
            each: async (cols, rows) => {
              goOn();
              columns = cols;
              await file!.write(cols, rows);
            },
          });
          if (!answer?.columns) throw no("This gives no rows to export.");
          return await file.finish(columns.length > 0 ? columns : answer.columns, goOn);
        } finally {
          if (!s.lost) await s.rollback().catch(() => {});
        }
      });
    } catch (err) {
      file?.drop();
      throw stopped ? STOPPED : failureOf(kind, name, err, this.connections.hidden(id));
    } finally {
      this.closing.signal.removeEventListener("abort", quit);
      if (exportId !== undefined) this.exports.delete(exportId);
      await this.connections.closeTab(tab);
    }
  }

  importLook({ path }: P<"db.importLook">): Promise<R<"db.importLook">> {
    return csvLook(csvFile(path));
  }
  async import({ id, database, schema, table: name, path, columns, yes, typed }: P<"db.import">): Promise<DbRun> {
    const { stage, kind } = this.connections.fields(id);
    const file = csvFile(path);
    const table = await this.tableOf(id, database, schema, name);
    if (table.kind !== "table") throw no("Rows can only be read into a table.");
    const used = columns.flatMap((c, i) => (c === null ? [] : [{ i, column: table.columns.find((t) => t.name === c) ?? (() => { throw no(`There is no column “${c.slice(0, 100)}” in this table any more. Choose the columns again.`); })() }]));
    if (used.length === 0) throw no("Choose for at least one column of the file where it goes.");
    if (new Set(used.map((u) => u.column.name)).size !== used.length) throw no("Two columns of the file go into the same column of the table. Choose another one for one of them.");
    const filled = used.find((u) => u.column.generated);
    if (filled) throw no(`“${filled.column.name}” is filled in by the database. Leave it out.`);
    const head = `INSERT INTO ${fullName(kind, kind === "mysql" || kind === "sqlite" ? null : schema, name)} (${used.map((u) => quote(kind, u.column.name)).join(", ")}) VALUES `;
    let count = 0;
    if (yes === null) for await (const row of csvRows(file)) count += row.length > 0 ? 1 : 0;
    const checks = [checkOf(`${head}(…)`, "rows", yes === null ? `Adds ${(count - 1).toLocaleString("en")} rows from ${file.name} to ${name}. All of them, or none.` : null, stage)];
    return this.twice(id, database, { yes, typed }, ["import", schema, name, file.path, file.mark, columns], checks, () =>
      this.together(id, database, async (s) => {
        const at = performance.now();
        let line = 0;
        let done = 0;
        let rows: (string | null)[][] = [];
        let letters = 0;
        const send = async () => {
          if (rows.length === 0) return;
          const params: (string | null)[] = [];
          const values = rows.map((row) => `(${row.map((v, i) => { const p = param(kind, params.length + 1, used[i]!.column.type, v); params.push(p.value); return p.sql; }).join(", ")})`);
          const [first, last] = [done + 2, done + 1 + rows.length];
          await s.run(head + values.join(", "), { params }).catch((err: unknown) => {
            const failed = this.failed(id, `${head}(…)`, err, true);
            throw new Failed(failed.sql, failed.message, `It is in one of the rows ${first} to ${last} of the file. ${failed.hint ?? ""}`.trim());
          });
          done += rows.length;
          rows = [];
          letters = 0;
        };
        const most = Math.max(1, Math.min(1_000, Math.floor(MAX_VALUES[kind] / used.length)));
        for await (const row of csvRows(file)) {
          line += 1;
          if (line === 1) continue;
          if (row.length > columns.length) throw new Failed("", `Row ${line} of the file has more columns than its first row. Nothing was changed.`, "Often a quote is missing there. Correct the file and choose it again.");
          rows.push(used.map((u) => plainField(row[u.i] ?? null)));
          letters += row.reduce((n, f) => n + (f?.length ?? 0), 0);
          if (rows.length >= most || letters > 1_000_000) await send();
        }
        await send();
        if (csvFile(path).mark !== file.mark) throw new Failed("", "The file was changed while it was read. Nothing was changed in the table.", "Choose it again.");
        return [{ kind: "done", sql: `${head}(…)`, ms: Math.round(performance.now() - at), changed: done, notice: null }];
      }),
    );
  }

  saved = () => this.kept.saved();
  past = ({ id, text, before = null }: P<"db.past">) => this.kept.past(id, text, before);
  pastSql = (id: string) => this.kept.pastSql(id);
  keep(query: P<"db.keep">) {
    const saved = this.kept.keep(query);
    this.changes.tell("databases");
    return saved;
  }
  forget(id: string): void {
    this.kept.forget(id);
    this.changes.tell("databases");
  }
  files = ({ path, like }: P<"db.files">) => filesIn(path, like);
}

/** Said to the user as it is. */
class Failed extends AppError {
  readonly sql: string;
  readonly hint: string | null;
  constructor(sql: string, message: string, hint: string | null) {
    super("conflict", message);
    this.sql = sql;
    this.hint = hint;
  }
}

/** The table a query is about, to name the file after. */
function titleOf(words: readonly { is: string; text: string }[]): string {
  const from = words.findIndex((w) => w.is === "word" && w.text === "from");
  if (from === -1) return "rows";
  let at = from + 1;
  while (words[at + 1]?.text === "." && words[at + 2]) at += 2;
  const table = words[at];
  return table && (table.is === "word" || table.is === "name") ? table.text : "rows";
}
