import { type ChildProcess, fork } from "node:child_process";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { AppError } from "../../lib/errors.ts";
import { type Answer, type Asked, DbError, type Driver, type Session } from "../driver.ts";
import { sqliteCatalog } from "./sqliteCatalog.ts";
import type { FromChild, ToChild } from "./sqliteChild.ts";

const CHILD = new URL("./sqliteChild.ts", import.meta.url);

/** Also true for a file with nothing in it: that is an empty database. */
export function isSqlite(path: string): boolean {
  let file: number | undefined;
  try {
    const { size } = statSync(path);
    if (size === 0) return true;
    file = openSync(path, "r");
    const head = Buffer.alloc(16);
    readSync(file, head, 0, 16, 0);
    return head.toString("latin1") === "SQLite format 3\0";
  } catch {
    return false;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

type Sent = ToChild extends infer M ? (M extends unknown ? Omit<M, "n"> : never) : never;

class SqliteSession implements Session {
  readonly reads = { kind: "sqlite" } as const;
  readonly id: string | null;
  lost = false;
  open = false;
  private n = 0;
  ended = false;
  private waiting: { n: number; resolve: (m: FromChild) => void; reject: (err: Error) => void; each: Asked["each"] } | null = null;
  private readonly child: ChildProcess;

  constructor() {
    // None of the app's own environment goes along.
    this.child = fork(CHILD, [], { serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"], env: {}, execArgv: ["--disable-warning=ExperimentalWarning"] });
    this.id = String(this.child.pid ?? "");
    this.child.on("message", (m: FromChild) => void this.heard(m));
    const gone = () => {
      this.lost = true;
      this.open = false;
      this.waiting?.reject(new DbError(this.ended ? "Stopped." : "SQLite ended before it was done.", { code: this.ended ? "stopped" : "", lost: true }));
      this.waiting = null;
    };
    this.child.on("exit", gone);
    this.child.on("error", gone);
  }

  private async heard(m: FromChild): Promise<void> {
    const w = this.waiting;
    if (!w || m.n !== w.n) return;
    this.open = m.open;
    if (m.portion) {
      try {
        await w.each?.(m.portion.columns, m.portion.rows);
        this.child.send({ n: m.n, go: true } satisfies ToChild);
      } catch (err) {
        this.child.send({ n: m.n, go: false } satisfies ToChild);
        w.reject(err as Error);
      }
      return;
    }
    this.waiting = null;
    if (m.error) w.reject(new DbError(m.error.message, m.error));
    else w.resolve(m);
  }
  ask(what: Sent, each?: Asked["each"]): Promise<FromChild> {
    if (this.lost) return Promise.reject(new DbError("The connection was lost.", { lost: true }));
    this.n += 1;
    const n = this.n;
    return new Promise((resolve, reject) => {
      this.waiting = { n, resolve, reject, each };
      this.child.send({ ...what, n } as ToChild);
    });
  }

  async run(sql: string, { each, ...asked }: Asked = {}): Promise<Answer[]> {
    try {
      const { answer } = await this.ask({ sql, asked: { ...asked, each: each !== undefined } }, each);
      return [answer!];
    } catch (err) {
      if (!(err instanceof DbError) || err.lost) throw err;
      const near = /near "((?:[^"]|"(?!:))*)": syntax error/.exec(err.message)?.[1];
      const unknown = /no such (?:table|column|function): (?:\w+\.)?([^\s]+)/.exec(err.message)?.[1];
      const at = near ?? unknown;
      const place = at === undefined ? -1 : sql.indexOf(at);
      throw new DbError(err.message, { code: err.code, readOnly: err.readOnly, at: /incomplete input/.test(err.message) ? sql.length : place === -1 ? null : place });
    }
  }
  async begin(read: boolean): Promise<void> {
    await this.run("BEGIN");
    if (read) await this.ask({ guard: true });
  }
  async commit(): Promise<void> {
    await this.ask({ guard: false });
    await this.run("COMMIT");
  }
  async rollback(): Promise<void> {
    if (this.lost) return;
    await this.ask({ guard: false });
    if (this.open) await this.run("ROLLBACK");
  }
  async stop(): Promise<void> {
    this.ended = true;
    await this.end();
  }
  async settle(): Promise<void> {}
  async close(): Promise<void> {
    await this.end();
  }
  private async end(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const over = new Promise<void>((done) => this.child.once("exit", () => done()));
    this.child.kill("SIGKILL");
    await over;
  }
}

export const sqlite: Driver = {
  kind: "sqlite",
  name: "SQLite",
  port: 0,
  catalog: sqliteCatalog,
  async connect(at) {
    const path = at.file ?? "";
    // SQLite would make a new empty file.
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new AppError("not_found", "There is no file at this path. Choose the file again.");
    if (!isSqlite(path)) throw new AppError("bad_request", "This file is no SQLite database, or it is encrypted. Choose another one.");
    const session = new SqliteSession();
    try {
      await session.ask({ open: path, onlyRead: at.onlyRead });
    } catch (err) {
      await session.close();
      throw err;
    }
    return session;
  },
};
