import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { type CommandRun, type PastCommand, type SavedCommand, serverPlace } from "../../../shared/servers.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { masked, plainText } from "./mask.ts";
import { type Followed, type Master, sessionProblem } from "./ssh.ts";

/** Of each server so much of the end is kept. */
const KEEP = 400_000;
const RUNS = 20;
const PAST = 5_000;
const PAGE = 300;
/** Of a command and of what it wrote, in the list; all of it comes when it is opened. */
const SHOWN = 300;
const FROM_PAST = "FROM server_past p LEFT JOIN threads t ON t.id = p.thread_id AND t.deleted_at IS NULL";
const WAIT_MS = 800;
const MAX_COMMAND = 20_000;
/** Of what it wrote, in the history. */
const MAX_RESULT = 8_000;

interface Live {
  run: CommandRun;
  stop: AbortController;
  /** Goes up with every change. */
  version: number;
  told: number;
}
export interface Past {
  by: "you" | "agent";
  threadId?: string | null;
  agent?: string | null;
  place: string;
  name: string;
  command: string;
  result?: string | null;
  how?: string | null;
  code?: number | null;
  ms?: number | null;
}

/** Saved commands, those that run now on one or many servers, and what ran. */
export class Commands {
  private readonly db: DatabaseSync;
  private readonly changes: Changes;
  private readonly live = new Map<string, Live>();

  constructor(db: DatabaseSync, changes: Changes) {
    this.db = db;
    this.changes = changes;
  }

  saved(): SavedCommand[] {
    return (this.db.prepare("SELECT id, name, command, servers_json FROM server_commands ORDER BY name COLLATE NOCASE").all() as { id: string; name: string; command: string; servers_json: string | null }[]).map((r) => ({ id: r.id, name: r.name, command: r.command, servers: r.servers_json === null ? null : (JSON.parse(r.servers_json) as string[]) }));
  }
  keep({ id, name, command, servers }: Omit<SavedCommand, "id"> & { id: string | null }): SavedCommand {
    const text = checkCommand(command);
    if (masked(text) !== text) throw new AppError("bad_request", "There seems to be a password or key in this command, and saved commands are not a safe place for one. Put {{password}} there: the app then asks for it each time.");
    const title = name.trim() || text.split("\n")[0]!.slice(0, 60);
    const at = id ?? randomUUID();
    const list = servers === null || servers.length === 0 ? null : JSON.stringify(servers);
    if (id === null) this.db.prepare("INSERT INTO server_commands (id, name, command, servers_json, created_at) VALUES (?, ?, ?, ?, ?)").run(at, title, text, list, new Date().toISOString());
    else if (this.db.prepare("UPDATE server_commands SET name = ?, command = ?, servers_json = ? WHERE id = ?").run(title, text, list, id).changes === 0) throw new AppError("not_found", "This saved command is not there any more.");
    this.changes.tell("servers");
    return { id: at, name: title, command: text, servers: list === null ? null : servers };
  }
  forget(id: string): void {
    this.db.prepare("DELETE FROM server_commands WHERE id = ?").run(id);
    this.changes.tell("servers");
  }

  // ---------- running ----------

  start(on: { id: string; name: string; line: () => Promise<Master> }[], given: string): string {
    const command = checkCommand(given);
    if (on.length === 0) throw new AppError("bad_request", "Choose at least one server.");
    const id = randomUUID();
    const live: Live = { run: { id, command, servers: on.map((s) => ({ id: s.id, name: s.name, state: "running", code: null, text: "", cut: false, problem: null, ms: 0 })) }, stop: new AbortController(), version: 0, told: -1 };
    this.live.set(id, live);
    for (const [old, l] of this.live) if (this.live.size > RUNS && l.run.servers.every((s) => s.state !== "running")) this.live.delete(old);
    on.forEach((s, i) => void this.one(live, i, s.line));
    return id;
  }
  private async one(live: Live, i: number, line: () => Promise<Master>): Promise<void> {
    const at = live.run.servers[i]!;
    const from = Date.now();
    const { signal } = live.stop;
    let going: Followed | undefined;
    const stop = () => going?.stop();
    try {
      const master = await line();
      if (!signal.aborted) {
        going = master.follow(live.run.command);
        signal.addEventListener("abort", stop, { once: true });
        let raw = "";
        let errors = "";
        const take = (d: string) => {
          raw += d;
          if (raw.length > KEEP * 1.2) {
            raw = raw.slice(-KEEP);
            raw = raw.slice(raw.indexOf("\n") + 1);
            at.cut = true;
          }
          at.text = plainText(raw);
          live.version += 1;
        };
        going.child.stdout!.setEncoding("utf8").on("data", take);
        going.child.stderr!.setEncoding("utf8").on("data", going.onErr((d) => ((errors = (errors + d).slice(-2_000)), take(d))));
        const code = await going.ended;
        const problem = code === 255 ? sessionProblem(errors) : null;
        if (!signal.aborted) Object.assign(at, { code, state: code === 0 ? "done" : "failed", problem, ...(problem && { text: "" }) });
      }
    } catch (err) {
      if (!(err instanceof AppError)) console.error("a command on a server failed", err);
      Object.assign(at, { state: "failed", problem: err instanceof AppError ? err.message : "This did not work. Try again." });
    }
    signal.removeEventListener("abort", stop);
    if (signal.aborted) at.state = "stopped";
    at.ms = Date.now() - from;
    live.version += 1;
    this.add({ by: "you", place: serverPlace(at.id), name: at.name, command: live.run.command, result: at.text, how: at.state === "stopped" ? "Stopped" : at.problem !== null ? "Did not run" : null, code: at.code, ms: at.ms });
  }
  async watch(id: string): Promise<CommandRun> {
    const live = this.live.get(id);
    if (!live) throw new AppError("not_found", "This run is not there any more. Its command is in the history.");
    for (const until = Date.now() + WAIT_MS; live.told === live.version && live.run.servers.some((s) => s.state === "running") && Date.now() < until; ) await new Promise((r) => setTimeout(r, 60));
    live.told = live.version;
    return live.run;
  }
  stop(id: string): void {
    this.live.get(id)?.stop.abort();
  }
  stopAll(): void {
    for (const l of this.live.values()) l.stop.abort();
  }

  // ---------- history ----------

  add(p: Past): void {
    const result = p.result ? masked(p.result).trimEnd() : "";
    this.db.prepare("INSERT INTO server_past (at, by, thread_id, agent, place, name, command, result, how, code, ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(new Date().toISOString(), p.by, p.threadId ?? null, p.agent ?? null, p.place, p.name, masked(p.command).slice(0, MAX_COMMAND), result === "" ? null : result.slice(-MAX_RESULT), p.how ?? null, p.code ?? null, p.ms ?? null);
    this.db.prepare("DELETE FROM server_past WHERE id <= (SELECT max(id) FROM server_past) - ?").run(PAST);
    this.changes.tell("servers");
  }
  /** The newest first. `before` = the id of the last one that is shown. */
  past(where: string | null, text: string, by: PastCommand["by"] | null = null, before: number | null = null): { past: PastCommand[]; more: boolean } {
    const like = `%${text.trim().replace(/[\\%_]/g, "\\$&")}%`;
    const rows = this.db
      .prepare(`SELECT p.id, p.at, p.by, p.thread_id, p.agent, p.place, p.name, p.how, p.code, p.ms, t.title AS chat, substr(p.command, 1, ${SHOWN}) AS command, substr(p.result, 1, ${SHOWN}) AS result,
          (length(p.command) > ${SHOWN} OR length(coalesce(p.result, '')) > ${SHOWN}) AS cut ${FROM_PAST}
        WHERE (? IS NULL OR p.place = ?) AND (? IS NULL OR p.by = ?) AND (? IS NULL OR p.id < ?) AND (p.command LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\') ORDER BY p.id DESC LIMIT ${PAGE + 1}`)
      .all(where, where, by, by, before, before, like, like) as Row[];
    return { past: rows.slice(0, PAGE).map(pastOf), more: rows.length > PAGE };
  }
  /** All of one. */
  pastOne(id: number): PastCommand {
    const row = this.db.prepare(`SELECT p.*, t.title AS chat, 0 AS cut ${FROM_PAST} WHERE p.id = ?`).get(id) as Row | undefined;
    if (!row) throw new AppError("not_found", "This command is not in the history any more. Close it and pick another one.");
    return pastOf(row);
  }
  /** Only what the user ran: what agents did stays to be looked up. */
  clear(): void {
    this.db.prepare("DELETE FROM server_past WHERE by = 'you'").run();
    this.changes.tell("servers");
  }
}

export function checkCommand(command: string): string {
  const text = command.replace(/\r\n?/g, "\n").trim();
  if (text === "") throw new AppError("bad_request", "Write a command first.");
  if (text.length > MAX_COMMAND || text.includes("\0")) throw new AppError("bad_request", "This command is too long. Upload it as a script and run that.");
  return text;
}

type Row = Record<string, string | number | null>;
const pastOf = (r: Row): PastCommand => ({ id: Number(r.id), at: String(r.at), by: r.by === "agent" ? "agent" : "you", threadId: r.chat === null ? null : (r.thread_id as string | null), chat: r.chat as string | null, agent: r.agent as string | null, place: String(r.place), where: String(r.name), command: String(r.command), cut: r.cut === 1, result: r.result as string | null, how: r.how as string | null, code: r.code as number | null, ms: r.ms as number | null });
