import { randomUUID } from "node:crypto";
import type { DbCheck, DbFields, DbPart, DbRun, DbStage } from "../../../shared/database.ts";
import { AppError } from "../lib/errors.ts";
import { classify, type Verdict } from "./classify.ts";
import type { Connections } from "./connections.ts";
import { type Answer, DbError, MAX_ANSWER, type Session } from "./driver.ts";
import { quote } from "./names.ts";
import { outsideBehind } from "./outside.ts";
import { plainOf } from "./plain.ts";
import { split, type Statement } from "./split.ts";
import type { Tokens } from "./tokens.ts";
import type { Reads } from "./words.ts";

const MAX_TEXT = 1_000_000;
const MAX_STATEMENTS = 500;
const MAX_ROWS = 10_000;
/** The first answer waits so long, so a quick statement needs no second question. */
const FIRST_MS = 1_500;
const WAIT_MS = 20_000;
const KEEP_MS = 5 * 60_000;
/** Letters of all answers of one run. */
const MAX_RUN = 2 * MAX_ANSWER;

export interface Asks {
  id: string;
  database: string | null;
  /** Where names without one are looked for first. */
  schema?: string | null;
  tab: string;
  sql: string;
  yes: string | null;
  /** The name of the connection, as the user typed it. */
  typed?: string | null;
  limit: number;
}
interface Run {
  asks: Asks;
  state: DbRun;
  done: Promise<void>;
  stopped: boolean;
  session: Session | null;
}
interface Judged {
  statement: Statement;
  verdict: Verdict;
}
export interface Ran {
  sql: string;
  ms: number;
  ok: boolean;
  rows: number | null;
  reads: boolean;
}

const STAGE: Record<DbStage, string> = { local: "", dev: "", qa: "", prod: " This is production." };
export const checkOf = (sql: string, does: DbCheck["does"], warning: string | null, stage: DbStage): DbCheck => ({ sql, does, warning: does === "reads" ? null : `${warning ?? ""}${STAGE[stage]}`.trim() || null });

/** On prod a yes counts only with the name of the connection beside it. Null = all is well. */
export const nameProblem = ({ stage, name }: DbFields, yes: string | null, typed: string | null | undefined): string | null =>
  stage !== "prod" || yes === null || typed?.trim() === name ? null : `Nothing was run: this is production. Type the name of the connection, “${name}”, exactly as it is written, and say yes again.`;

/** The schema that was picked for a session; what the user sets himself after that stays. */
const picked = new WeakMap<Session, string | null>();
/** `once` = only for the transaction that is open. */
export async function inSchema(s: Session, schema: string | null | undefined, once = false): Promise<void> {
  if (s.reads.kind !== "postgres" || (!once && (s.open || (picked.get(s) ?? null) === (schema ?? null))) || (once && !schema)) return;
  if (!schema) await s.run("RESET search_path");
  else await s.run("SELECT set_config('search_path', $1, $2::boolean)", { params: [[quote("postgres", schema), ...(schema === "public" ? [] : ["public"])].join(", "), String(once)] });
  if (!once) picked.set(s, schema ?? null);
}

/** What the user runs in the tabs: looked at, asked about, run, stopped. */
export class Runs {
  private readonly runs = new Map<string, Run>();
  private readonly connections: Connections;
  private readonly tokens: Tokens;
  private readonly ran: (asks: Asks, ran: Ran) => void;
  constructor(connections: Connections, tokens: Tokens, ran: (asks: Asks, ran: Ran) => void) {
    this.connections = connections;
    this.tokens = tokens;
    this.ran = ran;
  }

  async start(asks: Asks): Promise<DbRun & { runId: string }> {
    this.connections.fields(asks.id);
    if (asks.sql.length > MAX_TEXT) throw new AppError("bad_request", "This text is too long to run at once. Run it in parts.");
    for (const run of this.runs.values()) if (run.asks.tab === asks.tab && run.state.state === "running") throw new AppError("busy", "The last statement of this tab still runs. Wait for it, or stop it.");
    const runId = randomUUID();
    const run: Run = { asks: { ...asks, limit: Math.min(Math.max(1, asks.limit), MAX_ROWS) }, state: { state: "running" }, done: Promise.resolve(), stopped: false, session: null };
    for (const [id, old] of this.runs) if (old.asks.tab === asks.tab) this.runs.delete(id);
    this.runs.set(runId, run);
    run.done = this.go(run).then(
      (state) => void (run.state = state),
      (err: unknown) => {
        const { message, hint } = this.plain(asks.id, err);
        if (!(err instanceof AppError) && !(err instanceof DbError)) console.error("a statement could not be run:", message);
        run.state = { state: "ended", parts: [{ kind: "error", sql: "", ms: 0, message, hint, at: null }], stopped: run.stopped, open: false };
      },
    );
    void run.done.then(() => setTimeout(() => this.runs.delete(runId), KEEP_MS).unref());
    return { ...(await this.state(run, FIRST_MS)), runId };
  }
  wait(runId: string): Promise<DbRun> {
    return this.state(this.find(runId), WAIT_MS);
  }
  private find(runId: string): Run {
    const run = this.runs.get(runId);
    if (!run) throw new AppError("not_found", "What came out of this isn't kept any more. Run it again.");
    return run;
  }
  private async state(run: Run, ms: number): Promise<DbRun> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([run.done, new Promise((done) => (timer = setTimeout(done, ms)))]);
    clearTimeout(timer);
    return run.state;
  }
  async stop(runId: string): Promise<void> {
    const run = this.find(runId);
    if (run.state.state !== "running") return;
    run.stopped = true;
    await run.session?.stop();
  }
  /** Before its session goes. */
  async stopTab(tab: string): Promise<void> {
    for (const [id, run] of this.runs) {
      if (run.asks.tab !== tab) continue;
      await this.stop(id);
      this.runs.delete(id);
    }
  }

  private plain(id: string, err: unknown) {
    const { kind, name } = this.connections.driver(id);
    return plainOf(kind, name, err, this.connections.hidden(id));
  }

  /** Every statement of a text with what it does. Functions it calls are looked up in the database. */
  async judge(id: string, database: string | null, sql: string, reads: Reads, lookUp = true): Promise<Judged[]> {
    const statements = split(sql, reads);
    if (statements.length > MAX_STATEMENTS) throw new AppError("bad_request", `These are ${statements.length} statements. Run at most ${MAX_STATEMENTS} at once.`);
    const judged = statements.map((statement) => ({ statement, verdict: classify(statement, reads.kind) }));
    const calls = [...new Set(judged.filter((j) => j.verdict.does === "reads").flatMap((j) => j.verdict.calls))];
    if (!lookUp || !judged.some((j) => j.verdict.does === "reads")) return judged;
    const { catalog } = this.connections.driver(id);
    return this.connections.use(id, "own", database, async (s) => {
      const doing = new Set((calls.length === 0 ? [] : await catalog.doing(s, calls)).map((n) => n.toLowerCase()));
      const looked: Judged[] = [];
      for (const j of judged) {
        const does = j.verdict.does === "reads" ? j.verdict.calls.find((c) => doing.has(c.toLowerCase())) : undefined;
        const outside = j.verdict.does === "reads" ? await outsideBehind(catalog, s, j.statement.words) : null;
        const warning = outside ?? (does === undefined ? null : `Runs the function ${does}, which may change something.`);
        looked.push(warning === null ? j : { ...j, verdict: { ...j.verdict, does: "unknown", warning, outside: outside !== null } });
      }
      return looked;
    });
  }

  private async go(run: Run): Promise<DbRun> {
    const { asks } = run;
    const { kind } = this.connections.fields(asks.id);
    const before: DbPart[] = [];
    let undone: string | null = null;
    return this.connections.use(
      asks.id,
      { tab: asks.tab },
      asks.database,
      async (session) => {
        run.session = session;
        if (undone !== null) {
          // What comes now was meant for that transaction. Alone it would be something else.
          return { state: "ended", stopped: false, open: false, parts: [{ kind: "error", sql: asks.sql, ms: 0, message: `${undone}, and the transaction that was open in this tab was undone by the database.`, hint: "Nothing of this ran. Look at what is there now, then run it again, from BEGIN on.", at: null }] };
        }
        await session.settle();
        await inSchema(session, asks.schema);
        const fields = this.connections.fields(asks.id);
        const { may, stage } = fields;
        // Production always asks, also when the connection may change things.
        const free = may === "change" && stage !== "prod";
        const judged = await this.judge(asks.id, asks.database, asks.sql, session.reads, !free);
        if (run.stopped) return { state: "ended", parts: [], stopped: true, open: session.open };
        const checks = judged.map(({ statement, verdict }) => checkOf(statement.sql, verdict.does, verdict.warning, stage));
        const changes = checks.some((c) => c.does !== "reads");
        const what = ["run", asks.database, asks.schema ?? null, asks.tab, asks.sql];
        // Before the yes is used up: the name can be typed again.
        const unnamed = may === "read" ? null : nameProblem(fields, asks.yes, asks.typed);
        if (unnamed !== null) return { state: "refused", checks, message: unnamed };
        const allowed = free || this.tokens.take(asks.yes, asks.id, what);
        if (may === "read") {
          const turns = judged.some((j) => j.verdict.turns);
          if (changes) return { state: "refused", checks, message: "This connection may only read, and this can change something, or it can't be told for sure. To run it, open the connection's settings and set it to ask before each change." };
          if (turns) return { state: "refused", checks, message: "This connection may only read, so there is nothing to keep or undo. Remove BEGIN, COMMIT and ROLLBACK and run it again." };
        } else if (changes && !allowed) return { state: "asks", checks, token: this.tokens.give(asks.id, what) };

        // Also what looks like reading runs where the database refuses changes. Not after a yes: then it is what the user wants.
        const guarded = may === "read" || (!changes && !allowed && !session.open && !judged.some((j) => j.verdict.turns));
        const parts = [...before];
        const seen = await this.runAll(run, session, judged, guarded, may === "read", parts);
        if (seen) {
          checks[seen.index] = checkOf(judged[seen.index]!.statement.sql, "unknown", "The database says that this changes something.", stage);
          return { state: "asks", checks, token: this.tokens.give(asks.id, what) };
        }
        return { state: "ended", parts, stopped: run.stopped, open: session.open };
      },
      undefined,
      (gone) => {
        if (gone !== null) undone = gone;
        else before.push({ kind: "done", sql: "", ms: 0, changed: null, notice: `The connection had been lost, so this tab has a new one. ${kind === "sqlite" ? "" : "Temporary tables and settings of before are gone."}`.trim() });
      },
    );
  }

  /** Fills `parts`. Gives the statement that turned out to change something, when nothing may. */
  private async runAll(run: Run, session: Session, judged: readonly Judged[], guarded: boolean, undo: boolean, parts: DbPart[]): Promise<{ index: number } | null> {
    const { asks } = run;
    const started = performance.now();
    let room = MAX_RUN;
    let rows: number | null = null;
    let ok = true;
    let changesAfterAll: { index: number } | null = null;
    if (guarded) await session.begin(true);
    for (const [index, { statement, verdict }] of judged.entries()) {
      if (run.stopped) break;
      if (guarded && !session.open) throw new DbError("The transaction ended early, so the rest didn't run.");
      const wasOpen = session.open;
      const at = performance.now();
      try {
        const answers = await session.run(statement.sql, { limit: asks.limit, room: Math.min(MAX_ANSWER, Math.max(room, 1)) });
        const ms = Math.round(performance.now() - at);
        for (const answer of answers) {
          parts.push(partOf(answer, statement.sql, ms));
          rows = answer.columns ? answer.rows.length : answer.changed;
          room -= answer.rows.reduce((n, row) => n + row.reduce((m, c) => m + (typeof c === "string" ? c.length : 8), 0), 0);
        }
      } catch (err) {
        ok = false;
        if (guarded && !undo && err instanceof DbError && err.readOnly) {
          changesAfterAll = { index };
          break;
        }
        parts.push(this.errorOf(run, err, statement, Math.round(performance.now() - at), verdict, wasOpen && !guarded));
        break;
      }
    }
    if (guarded && !session.lost) {
      // What was read needs no keeping, but a setting like search_path should stay.
      if (undo || !ok) await session.rollback();
      else await session.commit();
    }
    if (!changesAfterAll) this.ran(asks, { sql: asks.sql, ms: Math.round(performance.now() - started), ok: ok && !run.stopped, rows, reads: judged.every((j) => j.verdict.does === "reads") });
    return changesAfterAll;
  }

  private errorOf(run: Run, err: unknown, statement: Statement, ms: number, verdict: Verdict, inTransaction: boolean): DbPart {
    const base = { kind: "error" as const, sql: statement.sql, ms, at: err instanceof DbError && err.at !== null ? statement.at + err.at : null };
    const plain = this.plain(run.asks.id, err);
    if (!(err instanceof DbError && err.lost)) return { ...base, message: run.stopped ? "Stopped." : plain.message, hint: run.stopped ? null : plain.hint };
    const undone = inTransaction ? " The transaction that was open was undone." : "";
    if (run.stopped) return { ...base, message: `Stopped.${undone}`, hint: null };
    if (verdict.does === "reads" || inTransaction) return { ...base, message: `The connection was lost while this ran.${undone}`, hint: "Run it again; it connects by itself." };
    return { ...base, message: "The connection was lost while this ran. It isn't known whether the change was made.", hint: "Look at the rows before you run it again. The app doesn't repeat it by itself." };
  }
}

export function partOf(answer: Answer, sql: string, ms: number): DbPart {
  return answer.columns ? { kind: "rows", sql, ms, result: { columns: answer.columns, rows: answer.rows, more: answer.more } } : { kind: "done", sql, ms, changed: answer.changed, notice: answer.notice };
}
