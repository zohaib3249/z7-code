import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { basename, delimiter, join, relative, resolve, sep } from "node:path";
import { type ChatProgram, PROGRAM_MINUTES, PROGRAMS_IN_ALL, PROGRAMS_PER_CHAT } from "../../../shared/later.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ChatBus } from "../chats/bus.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { ChatEvent, Thread } from "../chats/types.ts";
import type { Guard } from "../guardrails/guard.ts";
import type { Closes } from "../guardrails/rules.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { locked, lockProblem } from "../lib/lock.ts";
import { quote } from "../lib/quote.ts";
import { realPath } from "../lib/realPath.ts";
import { upTo } from "../preview/environment.ts";
import { Held, standIns } from "../programs/held.ts";
import type { Program, Programs } from "../programs/programs.ts";
import type { ToolCall } from "../providers/types.ts";
import { closedFor, setupFolders } from "../workspace/packages.ts";
import { settingsClosed } from "../workspace/settingFiles.ts";
import type { Pythons } from "../workspace/pythons.ts";
import { cleanEnv } from "../workspace/terminals.ts";
import { type Laters, MOST_IN_A_ROW } from "./laters.ts";
import { shellLine } from "../lib/powershell.ts";

const TICK_MS = 5000;
const TELL_MS = 1000;
const TAIL = 8000;
/** Over ones that are still in the list of a chat. */
const KEEP = 10;

/** When the agent goes on: `text` = as soon as it writes that. */
export interface Wake {
  end: "always" | "failed" | null;
  text: string | null;
  then: string;
}
interface Row {
  id: string;
  thread_id: string;
  by: ChatProgram["by"];
  name: string;
  command: string;
  folder: string;
  state: ChatProgram["state"];
  started_at: string;
  ended_at: string | null;
  until_at: string | null;
  code: number | null;
  tail: string;
  held_json: string;
  wake_json: string | null;
  closed_json: string;
}
interface Live {
  program: Program;
  held: Held;
  /** How far the agent has read. */
  read: number;
  /** It hears how it went from the call that started it. */
  starting: boolean;
  /** The text it is woken by came. */
  written: boolean;
  telling: NodeJS.Timeout | undefined;
}

export interface RunningDeps {
  db: DatabaseSync;
  store: ChatStore;
  bus: ChatBus;
  changes: Changes;
  programs: Programs;
  pythons: Pick<Pythons, "look">;
  packages: { before(copy: string, command: string): Promise<void> };
  isCopy: (path: string) => boolean;
  guard: Pick<Guard, "check" | "closed" | "free">;
  laters: Laters;
  dataDir: string;
  now?: () => Date;
}

/** Programs of a chat that go on after the answer. What a page needs to run is the preview's. */
export class Running {
  private readonly deps: RunningDeps;
  private readonly live = new Map<string, Live>();
  private timer: NodeJS.Timeout | undefined;
  private off: (() => void) | undefined;
  private closing = false;

  constructor(deps: RunningDeps) {
    this.deps = deps;
    deps.laters.about = (id) => this.about(id);
  }

  /** Call once the programs that were left over have been ended. */
  start(): void {
    const { bus, db, laters } = this.deps;
    const onEvent = (e: ChatEvent) => {
      if (e.type === "thread.deleted") void this.leave(e.threadId, true);
      else if (e.type === "thread.upserted" && e.payload.archivedAt !== null) void this.leave(e.threadId);
    };
    bus.on("event", onEvent);
    this.off = () => bus.off("event", onEvent);
    for (const r of this.rows("state = 'running'")) {
      db.prepare("UPDATE chat_programs SET state = 'closed', ended_at = ? WHERE id = ?").run(this.now().toISOString(), r.id);
      laters.say(r.thread_id, `${r.id}:over`, `“${r.name}” was stopped, because Z7 Code was closed. Start it again above the message field.`, true);
    }
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
  }
  /** What still runs is ended with all other programs of the app; the next start tells it. */
  stop(): void {
    this.closing = true;
    clearInterval(this.timer);
    this.off?.();
    for (const id of this.live.keys()) this.keep(id);
  }

  isBusy(threadId: string): boolean {
    return this.rows("thread_id = ? AND state = 'running'", threadId).length > 0;
  }

  /** The agent goes on when one of them is over, or writes something: what the user reads. Null = it waits for nothing. */
  waits(threadId: string): string | null {
    for (const r of this.rows("thread_id = ? AND by = 'agent' AND state = 'running' ORDER BY rowid", threadId)) {
      const wake = wakeOf(r);
      if (wake?.end === "always") return `Waits until “${r.name}” is over.`;
      if (wake && wake.text !== null && !this.live.get(r.id)?.written) return `Waits until “${r.name}” writes “${wake.text}”.`;
    }
    return this.deps.laters.waits(threadId);
  }
  /** What it waited for and is not woken by any more, for the agent. `since` = its last answer. */
  lost(threadId: string, since: string): string | null {
    const how: Partial<Record<ChatProgram["state"], string>> = { stopped: "was stopped by the user", closed: "was cut off, because the app was closed", over: "was ended, because its time was up", ended: "is over", failed: "failed" };
    const rows = this.rows("thread_id = ? AND by = 'agent' AND wake_json IS NOT NULL AND state <> 'running' AND ended_at >= ?", threadId, since);
    return rows.length === 0 ? null : rows.map((r) => `Your program ${JSON.stringify(r.name)} ${how[r.state]}.`).join(" ");
  }

  /** For the page: what runs, and what is over until the user writes again. */
  list(threadId: string): ChatProgram[] {
    const last = (this.deps.db.prepare("SELECT MAX(i.created_at) AS at FROM runs r JOIN items i ON i.run_id = r.id AND i.type = 'user_message' WHERE r.thread_id = ? AND (r.source = 'user' OR i.id <> r.user_item_id)").get(threadId) as { at: string | null }).at ?? "";
    return this.all(threadId).filter((p) => p.state === "running" || p.endedAt! > last);
  }
  /** The oldest first. */
  all(threadId: string): ChatProgram[] {
    return this.rows("thread_id = ? ORDER BY started_at, rowid", threadId).map((r) => {
      const l = this.live.get(r.id);
      const wake = wakeOf(r);
      return {
        id: r.id,
        threadId,
        by: r.by,
        name: r.name,
        command: r.command,
        folder: r.folder,
        state: r.state,
        startedAt: r.started_at,
        endedAt: r.ended_at,
        until: r.until_at,
        lines: (l ? l.program.lines : r.tail.split("\n")).filter((x) => x.trim() !== "").slice(-60),
        held: l?.held.list() ?? (JSON.parse(r.held_json) as string[]),
        wakes: r.state !== "running" || !wake ? [] : [...(wake.text === null ? [] : [`it writes “${wake.text}”`]), ...(wake.end === null ? [] : [wake.end === "always" ? "it is over" : "it fails"])],
      };
    });
  }

  /** By the user. The guardrails that say never hold for them too; what only asks is answered by the click. */
  async byUser(o: { id: string; threadId: string; name: string; command: string; folder: string; minutes: number | null }, closed: readonly Closes[] = [], by: ChatProgram["by"] = "you", wake: Wake | null = null): Promise<void> {
    const { guard } = this.deps;
    if (this.row(o.id)) return;
    const { thread, root, cwd } = this.place(o.threadId, o.folder);
    const verdict = guard.check(o.threadId, { tool: "Bash", input: { command: o.command }, cwd, helper: null }, null, { again: true });
    if (verdict.decision === "block") throw new AppError("conflict", `A guardrail stops this: ${verdict.title ?? verdict.reason}. Change the command, or the guardrail under Guardrails.`);
    // An install doesn't go into the user's own packages.
    const own = thread.workspaceKind === "new" ? this.deps.store.getProject(thread.projectId) : null;
    await this.run({ ...o, by, closed: [...guard.closed(thread, null).rules, ...(own ? setupFolders(own).flatMap((f) => [...closedFor(f), ...settingsClosed(f)]) : []), ...closed], wake }, root, cwd);
  }

  /** By the agent, after everything that is checked before a command of it (`asCommand`). */
  async byAgent(o: { threadId: string; name: string; command: string; folder: string; minutes: number; wake: Wake | null }, closed: readonly Closes[]): Promise<{ row: ChatProgram; out: string }> {
    const { root, cwd } = this.place(o.threadId, o.folder);
    if (this.deps.laters.wokenSince(o.threadId) >= MOST_IN_A_ROW) throw new AppError("conflict", `This chat woke itself ${MOST_IN_A_ROW} times since the user last wrote. Stop here: tell the user how it stands and ask whether to go on.`);
    const id = randomUUID();
    const l = await this.run({ ...o, id, by: "agent", minutes: Math.min(PROGRAM_MINUTES, o.minutes), closed, starting: true }, root, cwd);
    // Most of what goes wrong goes wrong at once.
    await Promise.race([l.program.ended, new Promise((r) => setTimeout(r, 1500))]);
    l.starting = false;
    return { row: this.view(o.threadId, id), out: this.read(o.threadId, id) };
  }

  /** Once more, by the user. It gets no more rights than the first time. */
  async again(threadId: string, id: string): Promise<void> {
    const r = this.mine(threadId, id);
    if (r.state === "running") return;
    const minutes = r.until_at === null ? null : Math.max(1, Math.round((Date.parse(r.until_at) - Date.parse(r.started_at)) / 60_000));
    await this.byUser({ id: randomUUID(), threadId, name: r.name, command: r.command, folder: r.folder, minutes }, JSON.parse(r.closed_json) as Closes[], r.by, wakeOf(r));
    this.forget(threadId, id);
  }

  longer(threadId: string, id: string, minutes: number | null): void {
    if (this.mine(threadId, id).state !== "running") throw new AppError("conflict", "It is over already. Start it again if you still need it.");
    this.deps.db.prepare("UPDATE chat_programs SET until_at = ? WHERE id = ?").run(minutes === null ? null : new Date(this.now().getTime() + minutes * 60_000).toISOString(), id);
    this.tell();
  }

  /** Twice is fine. */
  async end(threadId: string, id: string, how: "stopped" | "over" = "stopped"): Promise<void> {
    const l = this.live.get(id);
    if (!l || this.mine(threadId, id).state !== "running") return;
    this.over(id, how, null);
    await this.deps.programs.stop(l.program);
    this.keep(id);
    this.tell();
  }

  forget(threadId: string, id: string): void {
    const r = this.row(id);
    if (r?.thread_id !== threadId || r.state === "running") return;
    this.drop(id);
    this.tell();
  }

  /** What it wrote since the agent looked last, for the agent. */
  read(threadId: string, id: string, most = 20_000): string {
    const r = this.mine(threadId, id);
    const l = this.live.get(id);
    // It knows now, so nobody has to wake it for that.
    if (r.state !== "running") for (const what of ["end", "text"]) this.deps.laters.remove(threadId, `p:${id}:${what}`);
    if (!l) return r.tail === "" ? "It wrote nothing." : `The last it wrote:\n${quote("output", r.tail)}`;
    const { text, at, missed } = l.program.since(l.read);
    l.read = at;
    const cut = text.length > most;
    const held = l.held.list();
    return [text.trim() === "" ? "It wrote nothing new." : `${missed || cut ? "New since your last look, only the end of it" : "New since your last look"}:\n${quote("output", text.slice(-most))}`, held.length === 0 ? "" : `It wanted to open ${held.join(" and ")} on the user's computer. That is not let through.`].filter(Boolean).join("\n");
  }

  /** The folder of a chat is taken away. */
  async leaveFolder(path: string): Promise<void> {
    const { store } = this.deps;
    await Promise.all(this.rows("state = 'running'").filter((r) => isIn(realPath(resolve(store.getThread(r.thread_id)?.worktreePath ?? path, r.folder)), path)).map((r) => this.end(r.thread_id, r.id)));
  }

  tick(): void {
    for (const r of this.rows("state = 'running' AND until_at <= ?", this.now().toISOString())) void this.end(r.thread_id, r.id, "over");
  }

  // ----------

  private place(threadId: string, folder: string): { thread: Thread; root: string; cwd: string } {
    const thread = this.deps.store.getThread(threadId);
    if (!thread) throw threadNotFound();
    if (thread.archivedAt !== null) throw new AppError("conflict", "This chat is archived. Bring it back from the archive first.");
    if (thread.projectId === WITHOUT_REPO) throw new AppError("conflict", "This chat has no repo, so there is no folder to start a program in.");
    if (thread.interactionMode === "plan") throw new AppError("conflict", "This chat only looks and changes nothing, so no program is started. Switch it to Auto first.");
    const own = thread.worktreePath;
    if (own === null || !existsSync(own)) throw new AppError("conflict", "The folder of this chat is not ready. Send a message first, then start the program.");
    const cwd = realPath(resolve(own, folder));
    const root = this.deps.store.foldersOf(threadId).find((f) => isIn(cwd, f));
    if (root === undefined) throw new AppError("bad_request", "A program can only be started in the folders of this chat.");
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new AppError("bad_request", `There is no folder “${folder}” in this chat. Check the name.`);
    return { thread, root, cwd };
  }

  private async run(o: { id: string; threadId: string; by: ChatProgram["by"]; name: string; command: string; minutes: number | null; closed: readonly Closes[]; wake: Wake | null; starting?: boolean }, root: string, cwd: string): Promise<Live> {
    const { db, programs, pythons, packages, dataDir } = this.deps;
    const problem = lockProblem("The program");
    if (problem !== null) throw new AppError("conflict", problem);
    if (this.deps.isCopy(root)) await packages.before(root, o.command);
    if (this.closing) throw new AppError("busy", "Z7 Code is closing.");
    // Right before it starts: two at once could both be the last one.
    if (this.rows("thread_id = ? AND state = 'running'", o.threadId).length >= PROGRAMS_PER_CHAT) throw new AppError("conflict", `${PROGRAMS_PER_CHAT} programs run in this chat already. Stop one first.`);
    if (this.rows("state = 'running'").length >= PROGRAMS_IN_ALL) throw new AppError("conflict", `${PROGRAMS_IN_ALL} programs run in all chats together. Stop one first.`);
    for (const old of this.rows("thread_id = ? AND state <> 'running' ORDER BY started_at DESC, rowid DESC", o.threadId).slice(KEEP - 1)) this.drop(old.id);
    const held = new Held();
    const base = cleanEnv();
    const bins = [...upTo(realPath(root), cwd)].map((at) => join(at, "node_modules", ".bin")).filter((at) => existsSync(at));
    const env = { ...base, ...held.env, PYTHONUNBUFFERED: "1", PATH: [standIns(dataDir), pythons.look(root), ...bins, base.PATH ?? ""].join(delimiter) };
    const rules = [...new Map(o.closed.map((c) => [JSON.stringify(c), c])).values()];
    const project = this.deps.store.getProject(this.deps.store.getThread(o.threadId)?.projectId ?? "");
    const [program, args] = locked(...shellLine(o.command, "/bin/bash"), { env, cwd, open: [root], closed: { roots: [root, ...(project ? [project.rootPath] : [])], rules, ...(this.deps.guard.free.all ? { free: true as const } : {}) } });
    const now = this.now();
    const until = o.minutes === null ? null : new Date(now.getTime() + o.minutes * 60_000).toISOString();
    db.prepare("INSERT INTO chat_programs (id, thread_id, by, name, command, folder, state, started_at, until_at, wake_json, closed_json) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)").run(o.id, o.threadId, o.by, o.name, o.command, root === this.deps.store.getThread(o.threadId)?.worktreePath ? relative(realPath(root), cwd) : cwd, now.toISOString(), until, o.wake && JSON.stringify(o.wake), JSON.stringify(rules));
    let waits = o.wake?.text?.toLowerCase() ?? null;
    let near = "";
    const p = programs.start({
      owner: o.threadId,
      name: o.name,
      argv: [program, ...args],
      cwd,
      env,
      onOutput: (text) => {
        for (const line of text.split("\n")) held.heard(line);
        if (waits !== null) {
          near = (near + text.toLowerCase()).slice(-(waits.length + text.length));
          if (near.includes(waits)) {
            waits = null;
            const l = this.live.get(o.id);
            if (l) l.written = true;
            this.wake(o.id, "text");
          }
        }
        const l = this.live.get(o.id);
        // The page is not told with every line.
        if (l)
          l.telling ??= setTimeout(() => {
            l.telling = undefined;
            this.keep(o.id);
            this.tell();
          }, TELL_MS).unref();
      },
      onEnd: (code) => {
        this.over(o.id, code === 0 ? "ended" : "failed", code);
        this.keep(o.id);
        held.end();
      },
    });
    const l: Live = { program: p, held, read: 0, starting: o.starting === true, written: false, telling: undefined };
    this.live.set(o.id, l);
    this.tell();
    return l;
  }

  /** Once for each program: whoever is first says how it ended. */
  private over(id: string, state: ChatProgram["state"], code: number | null): void {
    const { db, laters } = this.deps;
    if (this.closing || !db.isOpen) return;
    if (db.prepare("UPDATE chat_programs SET state = ?, code = ?, ended_at = ? WHERE id = ? AND state = 'running'").run(state, code, this.now().toISOString(), id).changes === 0) return;
    const r = this.row(id)!;
    this.keep(id);
    const how = { ended: "has finished.", failed: "has failed. What it wrote last is above the message field.", stopped: "was stopped.", over: "was stopped, because its time was up.", running: "", closed: "" }[state];
    laters.say(r.thread_id, `${id}:over`, `“${r.name}” ${how}`, state === "failed" || state === "over");
    const end = wakeOf(r)?.end ?? null;
    if (state !== "stopped" && (end === "always" || (end === "failed" && state !== "ended"))) {
      // One message is enough.
      laters.remove(r.thread_id, `p:${id}:text`);
      this.wake(id, "end");
    }
    this.tell();
  }

  /** The chat goes on as soon as it is free, with no more rights than before. */
  private wake(id: string, what: "end" | "text"): void {
    const { laters } = this.deps;
    const r = this.row(id);
    const wake = r && wakeOf(r);
    if (!r || !wake || this.closing || this.live.get(id)?.starting) return;
    try {
      if (laters.wokenSince(r.thread_id) >= MOST_IN_A_ROW) return laters.say(r.thread_id, `${id}:enough`, `Claude was not woken for “${r.name}”: it went on by itself ${MOST_IN_A_ROW} times already. Write a message to go on.`, true);
      laters.add({ id: `p:${id}:${what}`, threadId: r.thread_id, by: "agent", text: wake.then, why: what === "text" ? `“${r.name}” wrote “${wake.text}”` : `“${r.name}” ${r.state === "ended" ? "has finished" : r.state === "over" ? "ran until its time was up" : "has failed"}`, when: { at: this.now().toISOString() } });
      setImmediate(() => laters.tick());
    } catch (err) {
      laters.say(r.thread_id, `${id}:enough`, `Claude could not be woken for “${r.name}”. ${err instanceof AppError ? err.message : "Write a message to go on."}`, true);
    }
  }

  /** For the woken agent: what the program it was woken for wrote. */
  private about(laterId: string): string | null {
    const id = /^p:(.+):(end|text)$/.exec(laterId)?.[1];
    const r = id === undefined ? null : this.row(id);
    if (!r) return null;
    const how = { running: "still runs", ended: "is done, without an error", failed: `failed${r.code === null ? "" : ` with exit code ${r.code}`}`, stopped: "was stopped", over: "was ended, because its time was up", closed: "ended, because the app was closed" }[r.state];
    return `The program ${JSON.stringify(r.name)} ${how}. ${this.read(r.thread_id, r.id, 5000)}`;
  }

  /** Its last words, so they are still there after a restart. */
  private keep(id: string): void {
    const l = this.live.get(id);
    if (l && this.deps.db.isOpen) this.deps.db.prepare("UPDATE chat_programs SET tail = ?, held_json = ? WHERE id = ?").run(l.program.lines.slice(-60).join("\n").slice(-TAIL), JSON.stringify(l.held.list()), id);
  }

  /** The chat is archived or deleted. */
  private async leave(threadId: string, gone = false): Promise<void> {
    try {
      await Promise.all(this.rows("thread_id = ?", threadId).map(async (r) => {
        await this.end(threadId, r.id);
        if (gone) this.drop(r.id);
      }));
    } catch (err) {
      console.error("a program of a chat could not be ended", err);
    }
  }

  private drop(id: string): void {
    const l = this.live.get(id);
    this.live.delete(id);
    clearTimeout(l?.telling);
    if (l) void this.deps.programs.stop(l.program);
    l?.held.end();
    this.deps.db.prepare("DELETE FROM chat_programs WHERE id = ?").run(id);
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
  private rows(where: string, ...values: string[]): Row[] {
    return this.deps.db.prepare(`SELECT * FROM chat_programs WHERE ${where}`).all(...values) as unknown as Row[];
  }
  private row(id: string): Row | null {
    return this.rows("id = ?", id)[0] ?? null;
  }
  private mine(threadId: string, id: string): Row {
    const r = this.row(id);
    if (r?.thread_id !== threadId) throw new AppError("conflict", "This program is not in the list any more.");
    return r;
  }
  private view(threadId: string, id: string): ChatProgram {
    return this.all(threadId).find((p) => p.id === id)!;
  }
  private tell(): void {
    this.deps.changes.tell("later");
  }
}

const isIn = (path: string, folder: string) => path === realPath(folder) || path.startsWith(realPath(folder) + sep);
const wakeOf = (r: Row): Wake | null => (r.wake_json === null ? null : (JSON.parse(r.wake_json) as Wake));

export const START_PROGRAM = "mcp__user__start_program";
/**
 * What starts a program is checked, asked about and remembered as the command it is, in its folder: there is no way
 * around a guardrail through this tool. `root` = the chat's folder.
 */
export function asCommand<C extends Pick<ToolCall, "tool" | "input" | "cwd">>(call: C, root: string): C {
  if (call.tool !== START_PROGRAM) return call;
  const { command, why, minutes, folder } = call.input;
  const most = typeof minutes === "number" ? Math.min(PROGRAM_MINUTES, minutes) : PROGRAM_MINUTES;
  return { ...call, tool: "Bash", input: { command: typeof command === "string" ? command : "", description: `${typeof why === "string" && why.trim() !== "" ? `${why.trim().replace(/[.!?]+$/, "")}. ` : ""}It goes on after the answer, for ${most} minutes at the most.` }, cwd: realPath(resolve(root, typeof folder === "string" ? folder : "")) };
}
export const nameFrom = (command: string): string => command.trim().split(/\s+/).slice(0, 3).map((w) => (w.startsWith("/") ? basename(w) : w)).join(" ").slice(0, 60);
