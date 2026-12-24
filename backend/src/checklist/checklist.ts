import type { DatabaseSync } from "node:sqlite";
import type { ChecklistChange, ChecklistCounts, ChecklistPoint, ChecklistView, PointNote, PointState } from "../../../shared/checklist.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { Run } from "../chats/types.ts";
import { providerOf } from "../../../shared/providers.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { ProviderEvent, ToolCall } from "../providers/types.ts";
import { waitsForAnswer } from "../runs/asks.ts";
import type { RunManager } from "../runs/RunManager.ts";
import { APP_SAYS, USER_WRITES } from "../runs/userWrites.ts";

/** For the chat's own agent, from the start. */
export const CHECKLIST_TEXT = `# Checklist
Whatever you build or change in three or more steps, or in several repos, gets a list before the first change; smaller work gets none. Load the tools for it once: ToolSearch with "select:TaskCreate,TaskUpdate". One point per step the user would recognise, with the check at the end as its own point. Set a point to in_progress when you start it and to completed as soon as it is done, not all at the end. The user sees it and may change it or comment on a point. End by saying which points are still open.`;

/** For another program than Claude, which has a list tool of its own or none. */
export const OWN_LIST_TEXT = `# Checklist
Whatever you build or change in three or more steps gets a list before the first change, with your own tool for it (todowrite, update_plan or what you have); smaller work gets none. One point per step the user would recognise, with the check at the end as its own point. Keep it up to date as you go: one point in progress, and done as soon as it is done. The user sees it beside the chat. Without such a tool, leave it out.`;

interface Note extends PointNote {
  /** Of the user: Claude was given it. */
  told?: boolean;
}
interface Point {
  id: string;
  /** Made by the page. */
  key?: string;
  text: string;
  state: PointState;
  by: ChecklistPoint["by"];
  /** Its number on Claude's own list. */
  task: string | null;
  /** What Claude knows of it. Whatever differs is still to be told. Null = nothing. */
  known: { text: string; state: PointState } | null;
  notes: Note[];
  /** When the user wrote or changed its words: then they are theirs, and Claude doesn't change them. */
  mine?: string;
  /** The user set its state last. */
  set?: "todo" | "done" | "out";
  /** Claude did something after it was told that the point is open again. */
  worked?: boolean;
  lines: number;
  /** Lines from answers before the one that counts now. */
  counted?: { run: string; before: number };
  /** The answer that changed it last. */
  run?: string;
  /** Finished with a list before this one. */
  old?: boolean;
  /** Deleted by the user. Kept, so what Claude still says about it changes nothing. */
  gone?: boolean;
}
interface List {
  points: Point[];
  next: number;
  /** Counts the user's changes. */
  rev: number;
  /** The conversation that knows the list. Null = it has to be told all of it again. */
  session: string | null;
  /** The user changed the order. */
  moved?: boolean;
}

const MOST = 100;
const MAX_TEXT = 500;
const MAX_NOTE = 4000;
const LIST_TOOLS = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskGet", "TaskList"]);
const NO_WORK = new Set([...LIST_TOOLS, "ToolSearch", "AskUserQuestion"]);
const GONE = "This point is not there any more. Reload the page.";
const WORDS: Record<PointState, string> = { todo: "to do", doing: "being worked on", done: "done", out: "left out" };
const CHANGES = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
/** So many changes in one answer without a list: Claude is reminded once. */
const REMIND_AT = 3;
const REMIND = `${APP_SAYS} you are changing things and there is no checklist, so the user can't see how far you are. If more than this one step belongs to the work, make the list now: ToolSearch with "select:TaskCreate,TaskUpdate", then a point per step, with what is done already as completed. Otherwise go on.`;
const HOW = `${APP_SAYS} “#” and a number is its number on your list. The name of a point after a number can be your own words, not the user's. Keep your list as the user has it:
- A point without a number: TaskCreate with exactly this subject and metadata {"point": "its id"}. The same for one whose number is no longer on your list.
- A comment of the user: do what it asks, then answer it at the point with TaskUpdate and metadata {"reply": "one or two sentences"}.
- A point that is open again is done only after you worked on it again.
- If you leave out a point of the user, set it to "deleted" with the reason as metadata {"reply": "…"}.`;

const HOW_OWN = `${APP_SAYS} keep your own list as the user has it, with the same words for each point. Do what a comment asks and answer it in your message. A point that is open again is done only after you worked on it again.`;

const now = () => new Date().toISOString();
const line = (text: string) => text.replace(/\s+/g, " ").trim();
const same = (a: string, b: string) => line(a).toLowerCase() === line(b).toLowerCase();
const isOpen = (p: Point) => p.state === "todo" || p.state === "doing";
const counts = (p: Point) => !p.gone && !p.old && p.state !== "out";
const stateOf = (s: unknown): PointState | null => (s === "pending" ? "todo" : s === "in_progress" ? "doing" : s === "completed" ? "done" : null);
/** What the user wrote since Claude's last answer there. */
const unanswered = (p: Point) => p.notes.slice(p.notes.findLastIndex((n) => n.by === "claude") + 1);
const untold = (p: Point) => p.notes.filter((n) => n.by === "you" && !n.told);
const ofUser = (p: Point) => p.mine !== undefined || p.by !== "claude" || p.notes.some((n) => n.by === "you");
const name = (p: Point, text = p.text) => `${p.task === null ? `(id ${p.id})` : `#${p.task}`} “${text}”`;
const replyOf = (input: Record<string, unknown>) => {
  const reply = (input.metadata as { reply?: unknown } | null | undefined)?.reply;
  return typeof reply === "string" ? reply.trim().slice(0, MAX_NOTE) : "";
};

/**
 * One list per chat that stays over all its answers. Claude keeps it with its own list tools; here it is kept for good, the
 * user changes it too, and what they change reaches Claude once. This one is the truth: Claude's own can get lost.
 */
export class Checklist {
  private readonly deps: { db: DatabaseSync; store: ChatStore; changes: Changes; runs: () => Pick<RunManager, "dispatch" | "asking" | "isAnswering">; /** The steps of the newest plan. */ planOf?: (threadId: string) => readonly { title: string; repo: string }[] };
  /** Calls of Claude's list tools that have not ended. */
  private readonly calls = new Map<string, Extract<ProviderEvent, { type: "tool.started" }>>();

  /** Changes in the answer that goes on, by chat. */
  private readonly changed = new Map<string, number>();

  constructor(deps: Checklist["deps"]) {
    this.deps = deps;
  }

  private read(threadId: string): List {
    const row = this.deps.db.prepare("SELECT data_json AS data FROM checklists WHERE thread_id = ?").get(threadId) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as List) : { points: [], next: 1, rev: 0, session: null };
  }
  private save(threadId: string, list: List): void {
    this.deps.db.prepare("INSERT INTO checklists (thread_id, data_json) VALUES (?, ?) ON CONFLICT (thread_id) DO UPDATE SET data_json = excluded.data_json").run(threadId, JSON.stringify(list));
    this.deps.changes.tell("checklist");
  }
  private add(list: List, p: Pick<Point, "text" | "by"> & Partial<Point>): Point {
    const point: Point = { id: `p${list.next++}`, state: "todo", task: null, known: null, notes: [], lines: 0, ...p };
    list.points.push(point);
    return point;
  }
  /** Everything on it is over, and that in an earlier answer: a new list begins. */
  private begin(list: List, runId: string): void {
    const all = list.points.filter((p) => !p.gone && !p.old);
    if (all.every((p) => !isOpen(p) && p.run !== runId && untold(p).length === 0)) for (const p of all) p.old = true;
  }

  // ---------- the user ----------

  view(threadId: string): ChecklistView {
    if (!this.deps.store.getThread(threadId)) throw threadNotFound();
    const list = this.read(threadId);
    const own = list.points.filter(counts);
    const points = list.points.filter((p) => !p.gone).map((p): ChecklistPoint => {
      const isNew = this.differs(p) && (p.by !== "plan" || p.known !== null || p.mine !== undefined || untold(p).length > 0);
      return { id: p.id, text: p.text, state: p.state, by: p.by, lines: p.lines, notes: p.notes.map(({ id, by, text, at }) => ({ id, by, text, at })), mark: isNew ? "new" : isOpen(p) && (p.mine !== undefined || p.set === "todo" || unanswered(p).length > 0) ? "seen" : null, old: p.old === true };
    });
    return { points, done: own.filter((p) => p.state === "done").length, total: own.length, work: list.points.some((p) => this.asks(p)) };
  }

  counts(): ChecklistCounts {
    const rows = this.deps.db.prepare("SELECT c.thread_id AS id, c.data_json AS data FROM checklists c JOIN threads t ON t.id = c.thread_id WHERE t.deleted_at IS NULL AND t.archived_at IS NULL").all() as { id: string; data: string }[];
    return Object.fromEntries(
      rows.flatMap(({ id, data }) => {
        const own = (JSON.parse(data) as List).points.filter(counts);
        return own.some(isOpen) ? [[id, { done: own.filter((p) => p.state === "done").length, total: own.length }]] : [];
      }),
    );
  }

  change(threadId: string, change: ChecklistChange): ChecklistView {
    if (!this.deps.store.getThread(threadId)) throw threadNotFound();
    const list = this.read(threadId);
    const words = (given: unknown, most: number) => {
      const text = typeof given === "string" ? given.trim() : "";
      if (text === "") throw new AppError("bad_request", "Write something first.");
      if (text.length > most) throw new AppError("bad_request", "This is too long. Make it shorter, or write it in the chat.");
      return text;
    };
    if (change.do === "add") {
      const text = line(words(change.text, MAX_TEXT));
      if (list.points.some((p) => p.key === change.key)) return this.view(threadId);
      if (list.points.filter((p) => !p.gone && !p.old).length >= MOST) throw new AppError("bad_request", `A checklist has at most ${MOST} points. Delete one first.`);
      this.add(list, { text, by: "you", mine: now(), key: String(change.key) });
    } else {
      const p = list.points.find((x) => x.id === change.id && !x.gone);
      if (!p) throw new AppError("not_found", GONE);
      switch (change.do) {
        case "reword": {
          const text = line(words(change.text, MAX_TEXT));
          if (p.text === text) return this.view(threadId);
          if (p.text !== change.was) throw new AppError("conflict", `This point was changed meanwhile. It now says: “${p.text}”. Look at it, then save again.`);
          Object.assign(p, { text, mine: now(), old: false });
          break;
        }
        case "state": {
          if (!["todo", "done", "out"].includes(change.state)) throw new AppError("bad_request", GONE);
          if (p.state === change.state) return this.view(threadId);
          Object.assign(p, { state: change.state, set: change.state, worked: false, old: false });
          break;
        }
        case "move": {
          const at = change.before === null ? null : list.points.find((x) => x.id === change.before);
          if (at === undefined) throw new AppError("not_found", GONE);
          if (at === p) return this.view(threadId);
          list.points.splice(list.points.indexOf(p), 1);
          list.points.splice(at === null ? list.points.length : list.points.indexOf(at), 0, p);
          list.moved = true;
          break;
        }
        case "comment": {
          const text = words(change.text, MAX_NOTE);
          if (p.notes.some((n) => n.id === change.key)) return this.view(threadId);
          p.notes.push({ id: String(change.key), by: "you", text, at: now() });
          // Something is not right with what was done, or left out by Claude.
          if (p.state === "done" || (p.state === "out" && p.set !== "out")) Object.assign(p, { state: "todo", set: "todo", worked: false });
          p.old = false;
          break;
        }
        case "delete":
          if (p.known === null) list.points.splice(list.points.indexOf(p), 1);
          else p.gone = true;
          break;
        default:
          throw new AppError("bad_request", GONE);
      }
    }
    list.rev += 1;
    this.save(threadId, list);
    return this.view(threadId);
  }

  /** While Claude works it gets the changes by itself. In two tabs it is one message. */
  async goOn(threadId: string): Promise<void> {
    const { runs } = this.deps;
    if (!this.view(threadId).work || runs().isAnswering(threadId)) return;
    if (runs().asking(threadId)) throw new AppError("conflict", waitsForAnswer(this.deps.store.getThread(threadId)?.model));
    await runs().dispatch({ commandId: `checklist:${threadId}:${this.read(threadId).rev}`, threadId, text: "Go on with what I changed on the checklist." });
  }

  // ---------- what Claude is told ----------

  private differs(p: Point): boolean {
    if (p.gone) return p.known !== null;
    return p.known === null ? !p.old && isOpen(p) : p.known.text !== p.text || p.known.state !== p.state || untold(p).length > 0;
  }
  /** Something to do, not only something to know. */
  private asks(p: Point): boolean {
    return !p.gone && this.differs(p) && (untold(p).length > 0 || (isOpen(p) && p.by !== "plan") || p.set === "todo");
  }
  private knows(list: List): void {
    delete list.moved;
    for (const p of list.points) {
      p.known = p.gone ? null : { text: p.text, state: p.state };
      for (const n of p.notes) if (n.by === "you") n.told = true;
    }
  }

  /** What the user changed since Claude was told last. Null = nothing. */
  private news(list: List, how: string): string | null {
    const said: string[] = [];
    const plan: string[] = [];
    for (const p of list.points) {
      if (!this.differs(p)) continue;
      const { known } = p;
      const was = name(p, known?.text);
      if (p.gone) {
        said.push(`I deleted ${was}. Take it off your list.`);
        continue;
      }
      if (known === null) (p.by === "plan" && p.mine === undefined ? plan : said).push(p.by === "you" ? `I added ${name(p)}.` : name(p));
      else {
        if (known.text !== p.text) said.push(`${was} is called “${p.text}” now.`);
        if (known.state !== p.state) said.push(p.state === "done" ? `I ticked ${was}: it is done.` : p.state === "out" ? `I left out ${was}: don't do it.` : `${was} is not done: it is open again.`);
      }
      for (const n of untold(p)) said.push(`On ${name(p)} I wrote: ${n.text}`);
    }
    if (list.moved && said.length + plan.length > 0) said.push(`This is the order I want: ${list.points.filter((p) => counts(p) && isOpen(p)).map((p) => name(p)).join(", ")}.`);
    if (said.length + plan.length === 0) return null;
    return [said.length === 0 ? "" : `${USER_WRITES} I changed the checklist.\n${said.map((s) => `- ${s}`).join("\n")}`, plan.length === 0 ? "" : `${APP_SAYS} the steps of the plan are the points of the checklist now:\n${plan.map((s) => `- ${s}`).join("\n")}`, how].filter(Boolean).join("\n\n");
  }

  /** For a Claude that doesn't remember it. */
  private whole(list: List, how: string): string | null {
    const all = list.points.filter((p) => !p.gone && !p.old);
    if (!all.some((p) => isOpen(p))) return null;
    const rows = all.map((p) => {
      const open = unanswered(p).map((n) => ` The user wrote on it, not answered yet: ${n.text}`);
      return `- ${name(p)}, ${WORDS[p.state]}${p.by === "you" ? ", added by the user" : ""}${p.set === "todo" ? ", the user opened it again" : ""}.${open.join("")}`;
    });
    return `${APP_SAYS} this is the checklist of this chat as it is now.\n${rows.join("\n")}\n\n${how}`;
  }

  private tells(threadId: string, whole = false): string | null {
    const list = this.read(threadId);
    const session = this.sessionOf(threadId);
    // One that never heard of it only needs what is new.
    const lost = list.session !== session && list.points.some((p) => p.known !== null);
    const how = this.isClaude(threadId) ? HOW : HOW_OWN;
    const text = (whole || lost ? this.whole(list, how) : null) ?? this.news(list, how);
    if (text === null) return null;
    this.knows(list);
    list.session = session;
    this.save(threadId, list);
    return text;
  }
  private isClaude(threadId: string): boolean {
    return providerOf(this.deps.store.getThread(threadId)?.model ?? "") === "claude";
  }
  private sessionOf(threadId: string): string | null {
    return this.deps.store.getThread(threadId)?.claudeSessionId ?? null;
  }

  /** In front of a message, when it goes to Claude right after. `plan` = the message starts it. */
  note(run: Run, plan: boolean): string | null {
    const { threadId } = run;
    this.changed.delete(threadId);
    if (plan) this.fromPlan(threadId, this.deps.planOf?.(threadId) ?? [], run.id);
    const text = this.tells(threadId);
    return text === null ? null : `<note>${text}</note>`;
  }

  /** Claude Code shortened the chat. */
  shortened(threadId: string): string | null {
    return this.tells(threadId, true);
  }

  /** Before each call of a chat: at its next step Claude hears what the user changed, and it can't undo that. */
  check(threadId: string, call: ToolCall): { block: string } | { note: string } | null {
    const list = this.read(threadId);
    if (!list.points.some((x) => !x.gone && !x.old)) {
      const reminder = this.remind(threadId, call);
      if (reminder !== null || list.points.length === 0) return reminder;
    }
    const p = call.tool === "TaskUpdate" ? list.points.find((x) => x.task === String(call.input.taskId) && !x.gone) : undefined;
    const block = p ? this.refuse(p, call.input) : null;
    if (!NO_WORK.has(call.tool)) {
      const again = list.points.filter((x) => x.set === "todo" && !x.worked && !this.differs(x));
      for (const x of again) x.worked = true;
      if (again.length > 0) this.save(threadId, list);
    }
    // Other programs hear nothing in between: it goes with the next message.
    const note = call.helper === null && this.isClaude(threadId) ? this.tells(threadId) : null;
    if (block !== null) return { block: [block, note].filter(Boolean).join("\n\n") };
    return note === null ? null : { note };
  }

  /** What its helpers change counts too; only the chat's own agent keeps the list. */
  private remind(threadId: string, call: ToolCall): { note: string } | null {
    const n = (this.changed.get(threadId) ?? 0) + (CHANGES.has(call.tool) ? 1 : 0);
    // Past the mark = it was said.
    const say = n >= REMIND_AT && Number.isFinite(n) && call.helper === null && !LIST_TOOLS.has(call.tool) && this.isClaude(threadId);
    this.changed.set(threadId, say ? Infinity : n);
    return say ? { note: REMIND } : null;
  }

  /** Why Claude can't change this point like that. */
  private refuse(p: Point, input: Record<string, unknown>): string | null {
    const to = stateOf(input.status);
    const reply = replyOf(input);
    if (input.status === "deleted") return ofUser(p) && p.set !== "out" && reply === "" ? `This point is the user's, so it is not taken away without a word. Do it, or call this again with the reason as metadata {"reply": "…"}.` : null;
    if (to === null || to === p.state) return null;
    if (p.set === "out" || p.set === "done") return p.set === "out" ? "The user left this point out. Leave it." : "The user ticked this point themselves. If something is left to do there, make a new point for it.";
    if (to !== "done") return null;
    if (p.set === "todo" && !p.worked) return "The user opened this point again, and you have not worked on it since. Do that first.";
    return unanswered(p).length > 0 && reply === "" ? `The user wrote on this point: ${unanswered(p).map((n) => n.text).join(" / ")}\nCall this again with your answer to that as metadata {"reply": "one or two sentences"}.` : null;
  }

  /** Claude wants to end its answer, and the user changed something it has not heard: it goes on with that. */
  ending(threadId: string): string | null {
    return this.read(threadId).points.some((p) => this.asks(p)) ? this.tells(threadId) : null;
  }

  /** Points of the user that are still open, before the work is sent. Null = none. */
  left(threadId: string): { names: string[]; text: string } | null {
    const open = this.read(threadId).points.filter((p) => counts(p) && isOpen(p) && (p.mine !== undefined || p.set === "todo" || unanswered(p).length > 0));
    if (open.length === 0) return null;
    const news = this.tells(threadId);
    return { names: open.map((p) => p.text), text: [`These points of the user on the checklist are still open: ${open.map((p) => name(p)).join(", ")}.`, news].filter(Boolean).join("\n\n") };
  }

  // ---------- what Claude does with its list ----------

  /** The steps of a plan the user started come first. */
  private fromPlan(threadId: string, steps: readonly { title: string; repo: string }[], runId: string): void {
    const list = this.read(threadId);
    this.begin(list, runId);
    const before = list.points.filter((p) => !(p.by === "plan" && p.state === "todo" && p.known === null && p.mine === undefined && p.notes.length === 0));
    list.points = [];
    for (const { title, repo } of steps) {
      const text = line(repo === "" ? title : `${title} (${repo})`).slice(0, MAX_TEXT);
      const at = before.findIndex((p) => !p.old && !p.gone && isOpen(p) && same(p.text, text));
      if (at === -1) this.add(list, { text, by: "plan" });
      else list.points.push(...before.splice(at, 1));
    }
    list.points.push(...before);
    this.save(threadId, list);
  }

  /** What Claude did. Lists of its helpers are left out; one that ends a point of this list counts, because it is the same list. */
  heard(run: Run, e: ProviderEvent): void {
    if (e.type === "tool.started" && LIST_TOOLS.has(e.name)) this.calls.set(e.toolUseId, e);
    if (e.type !== "tool.done") return;
    const call = this.calls.get(e.toolUseId);
    if (!call) return;
    this.calls.delete(e.toolUseId);
    if (e.isError) return;
    const list = this.read(run.threadId);
    const mine = !call.parent;
    const { input } = call;
    if (call.name === "TodoWrite" && mine) {
      this.setAll(list, input.todos, run.id);
      list.session = this.sessionOf(run.threadId);
    } else if (call.name === "TaskCreate" && mine) {
      const task = (e.data as { task?: { id?: unknown } } | undefined)?.task?.id ?? /#(\w+)/.exec(e.output)?.[1];
      const text = line(String(input.subject ?? "")).slice(0, MAX_TEXT);
      if (task === undefined || text === "") return;
      // Its list was begun anew: the number is another point now.
      for (const p of list.points) if (p.task === String(task)) p.task = null;
      const id = (input.metadata as { point?: unknown } | null | undefined)?.point;
      let p = list.points.find((x) => !x.gone && x.id === id) ?? list.points.find((x) => !x.gone && !x.old && x.task === null && same(x.text, text));
      if (!p) {
        this.begin(list, run.id);
        p = this.add(list, { text, by: "claude" });
        p.known = { text, state: "todo" };
      }
      Object.assign(p, { task: String(task), run: run.id });
      list.session ??= this.sessionOf(run.threadId);
    } else if (call.name === "TaskUpdate") {
      const p = list.points.find((x) => x.task === String(input.taskId) && !x.gone);
      if (!p) return;
      if ((e.data as { success?: boolean } | undefined)?.success === false) {
        // Its own list is gone.
        p.task = null;
        list.session = null;
      } else this.update(list, p, input, run.id, e.toolUseId);
    } else return;
    this.save(run.threadId, list);
  }

  private update(list: List, p: Point, input: Record<string, unknown>, runId: string, callId: string): void {
    const reply = replyOf(input);
    if (reply !== "") p.notes.push({ id: callId, by: "claude", text: reply, at: now() });
    p.run = runId;
    if (typeof input.subject === "string" && line(input.subject) !== "" && p.mine === undefined) {
      p.text = line(input.subject).slice(0, MAX_TEXT);
      if (p.known) p.known.text = p.text;
    }
    if (input.status === "deleted") {
      p.task = null;
      if (!ofUser(p)) return void list.points.splice(list.points.indexOf(p), 1);
      if (p.set !== "out" && p.set !== "done") (delete p.set, Object.assign(p, { state: "out", known: { text: p.text, state: "out" } }));
      return;
    }
    const to = stateOf(input.status);
    if (to !== null) this.moves(p, to);
  }
  private moves(p: Point, to: PointState): void {
    // What the user set and Claude doesn't know yet stays; it is told to Claude.
    const theirs = (p.known !== null && p.known.state !== p.state) || p.set === "out" || p.set === "done" || (to === "done" && p.set === "todo" && !p.worked);
    if (!theirs) p.state = to;
    if (!theirs && to === "done") delete p.set;
    p.known = { text: p.known?.text ?? p.text, state: to };
  }

  /** The older list tool writes all of it each time. */
  private setAll(list: List, given: unknown, runId: string): void {
    const todos = (Array.isArray(given) ? (given as { content?: unknown; status?: unknown }[]) : []).map((t) => ({ text: line(String(t.content ?? "")).slice(0, MAX_TEXT), to: stateOf(t.status) ?? "todo" }));
    if (todos.some((t) => !list.points.some((p) => !p.old && !p.gone && same(p.text, t.text)))) this.begin(list, runId);
    for (const { text, to } of todos) {
      const p = list.points.find((x) => !x.old && same(x.text, text)) ?? this.add(list, { text, by: "claude", known: { text, state: "todo" } });
      if (p.gone) continue;
      p.known ??= { text: p.text, state: p.state };
      p.run = runId;
      this.moves(p, to);
    }
    list.points = list.points.filter((p) => p.old || p.gone || ofUser(p) || todos.some((t) => same(t.text, p.text)));
  }

  /** `step` = its number, or its words. */
  lines(run: Run, step: string, lines: number): void {
    const list = this.read(run.threadId);
    const p = list.points.find((x) => x.task === step) ?? list.points.find((x) => !x.old && !x.gone && same(x.text, step));
    if (!p) return;
    if (p.counted?.run !== run.id) p.counted = { run: run.id, before: p.lines };
    if (p.lines === p.counted.before + lines) return;
    p.lines = p.counted.before + lines;
    this.save(run.threadId, list);
  }
}
