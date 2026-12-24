import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Limits } from "../guardrails/limits.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { AskInput } from "../providers/claude/ask.ts";
import type { Job, JobKind } from "./types.ts";

type Row = Record<string, string | null>;
/** One question to Claude; what it costs is counted by itself. */
export type Ask = <T>(input: Omit<AskInput, "spent" | "usage" | "executable" | "env" | "signal">) => Promise<T>;
/** The same, before it is known what the money is for. */
export type AskClaude = <T>(input: AskInput) => Promise<T>;

export interface NewJob<Asked, Result> {
  commandId: string;
  kind: JobKind;
  projectId: string | null;
  about?: string;
  asked: Asked;
  /** What the money is for, in the list of costs. */
  costs: string;
  work: (ask: Ask, signal: AbortSignal) => Promise<Result>;
}

/** What stops everything that uses Claude; `Stops` in `limits/stops.ts`. */
export interface JobGate {
  refusal(): string | null;
  opened(signal: AbortSignal): Promise<void>;
  onChange(fn: () => void): () => void;
}

const CLOSED = "The app was closed while Claude worked on this. Start it again.";

/** Runs them, keeps what came out, and tells the pages. */
export class Jobs {
  private readonly db: DatabaseSync;
  private readonly changes: Changes;
  private readonly limits: Limits;
  private readonly askClaude: AskClaude;
  gate: JobGate | null = null;
  private readonly running = new Map<string, AbortController>();
  private waiting: (() => void)[] = [];

  constructor(db: DatabaseSync, changes: Changes, limits: Limits, askClaude: AskClaude) {
    this.db = db;
    this.changes = changes;
    this.limits = limits;
    this.askClaude = askClaude;
  }

  /** Call once at start-up. */
  recover(): void {
    this.db.prepare("UPDATE jobs SET status = 'failed', error = ?, ended_at = ? WHERE status = 'running'").run(CLOSED, new Date().toISOString());
  }

  /** Starts it and answers at once. The same `commandId` again is the same job. */
  start<Asked, Result>({ commandId, kind, projectId, about = "", asked, costs, work }: NewJob<Asked, Result>): Job<Asked, Result> {
    const before = this.db.prepare("SELECT * FROM jobs WHERE command_id = ?").get(commandId) as Row | undefined;
    if (before) return fromRow(before) as Job<Asked, Result>;
    this.mayStart();
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO jobs (id, command_id, kind, project_id, about, status, asked_json, created_at) VALUES (?, ?, ?, ?, ?, 'running', ?, ?)")
      .run(id, commandId, kind, projectId, about, JSON.stringify(asked), new Date().toISOString());
    const stop = new AbortController();
    this.running.set(id, stop);
    this.changes.tell("jobs");
    void work(this.asker(costs, stop.signal, true), stop.signal).then(
      (result) => this.end(id, "done", result, null),
      (err: unknown) => {
        if (!(err instanceof AppError) && !stop.signal.aborted) console.error(`${kind} job failed`, err);
        this.end(id, stop.signal.aborted ? "stopped" : "failed", null, err instanceof AppError ? err.message : "Something went wrong in the app. Try again.");
      },
    );
    return this.get(id) as Job<Asked, Result>;
  }

  /**
   * Asks Claude, counted for the day. For work that is no job of its own. `waits` = when everything is stopped, it asks
   * once it goes on, and asks again what was cut off; otherwise it says why it can't.
   */
  asker(costs: string, signal: AbortSignal, waits = false): Ask {
    return async (input) => {
      for (;;) {
        if (waits && this.gate) await this.gate.opened(signal);
        this.mayStart();
        const cut = new AbortController();
        const off = this.gate?.onChange(() => this.gate!.refusal() !== null && cut.abort());
        try {
          return await this.askClaude({ ...input, signal: AbortSignal.any([signal, cut.signal]), spent: (dollars) => this.limits.spent(costs, dollars) });
        } catch (err) {
          if (!cut.signal.aborted || signal.aborted) throw err;
          if (!waits) this.mayStart();
        } finally {
          off?.();
        }
      }
    };
  }

  /** As it is when it has ended, however it ended. */
  async ended(id: string): Promise<Job> {
    while (this.running.has(id)) await new Promise<void>((resolve) => (this.waiting.push(resolve), undefined));
    return this.get(id);
  }

  stop(id: string): void {
    this.running.get(id)?.abort();
  }

  /** With the app: ends the processes. */
  close(): void {
    for (const stop of this.running.values()) stop.abort();
  }

  get(id: string): Job {
    const row = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new AppError("not_found", "This is not there any more. Start it again.");
    return fromRow(row);
  }

  /** The newest ones, the oldest of them first. */
  list(kind: JobKind, projectId: string | null, about = "", limit = 50): Job[] {
    const rows = this.db.prepare("SELECT * FROM jobs WHERE kind = ? AND project_id IS ? AND about = ? ORDER BY created_at DESC, rowid DESC LIMIT ?").all(kind, projectId, about, limit) as Row[];
    return rows.reverse().map(fromRow);
  }

  /** What came out of it changed: a part was used. */
  change<Result>(id: string, how: (result: Result) => Result): void {
    const { result } = this.get(id);
    if (result === null) return;
    this.db.prepare("UPDATE jobs SET result_json = ? WHERE id = ?").run(JSON.stringify(how(result as Result)), id);
    this.changes.tell("jobs");
  }

  /** The user is done with it. */
  forget(id: string): void {
    this.stop(id);
    this.db.prepare("DELETE FROM jobs WHERE id = ?").run(id);
    this.changes.tell("jobs");
  }

  private mayStart(): void {
    const refusal = this.gate?.refusal() ?? null;
    if (refusal !== null) throw new AppError("conflict", refusal);
  }

  private end(id: string, status: Job["status"], result: unknown, error: string | null): void {
    this.running.delete(id);
    queueMicrotask(() => {
      for (const go of this.waiting.splice(0)) go();
    });
    this.db.prepare("UPDATE jobs SET status = ?, result_json = ?, error = ?, ended_at = ? WHERE id = ? AND status = 'running'").run(status, result === null ? null : JSON.stringify(result), error, new Date().toISOString(), id);
    this.changes.tell("jobs");
  }
}

function fromRow(r: Row): Job {
  return {
    id: r.id!,
    kind: r.kind as JobKind,
    projectId: r.project_id ?? null,
    about: r.about ?? "",
    status: r.status as Job["status"],
    asked: JSON.parse(r.asked_json!),
    result: r.result_json ? JSON.parse(r.result_json) : null,
    error: r.error ?? null,
    createdAt: r.created_at!,
    endedAt: r.ended_at ?? null,
  };
}
