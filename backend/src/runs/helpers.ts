import { ALONE } from "./noQuestions.ts";
import type { DatabaseSync } from "node:sqlite";
import type { AskLine, HelperLine, HelperNote, HelperView, PartLine } from "../../../shared/helpers.ts";
import { fullName, nameFromWork } from "../../../shared/agentNames.ts";
import type { ChatBus } from "../chats/bus.ts";
import { itemFromRow, threadNotFound, type ChatStore } from "../chats/store.ts";
import { MESSAGE, WAITS } from "../chats/itemsFromProvider.ts";
import type { ChatEvent, HelperPayload, Item, RunSource, RunStatus, ToolPayload } from "../chats/types.ts";
import { pathOf } from "../guardrails/rules.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { ModelTokens, SessionAgent, ToolCall } from "../providers/types.ts";
import { ASK_MAIN, KEPT, USER_SERVER } from "../tools/askUser.ts";
import { type OwnTool, OwnToolError } from "../tools/ownServer.ts";
import { isOurs, START_AGENTS } from "../providers/agents/tool.ts";
import type { Earlier } from "../providers/agents/withAgents.ts";
import type { RunManager } from "./RunManager.ts";
import { APP_SAYS, USER_WRITES } from "./userWrites.ts";

type HelperItem = Item<HelperPayload>;
type Row = Parameters<typeof itemFromRow>[0];
type NoteRow = { id: string; text: string | null; state: HelperNote["state"]; created_at: string };

const CHANGES_FILES = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
/** How an agent gives its answer. */
const HAND_BACK = "SubagentHandback";
const MAX_NOTE = 20_000;
/** The chat's own agent, where helpers stand with Claude Code's name for them. */
const MAIN = "";
interface Question { question: string; answer: { id: string; said: string } | null; waits: boolean }
/** What agents write to each other in one chat. */
interface Letters {
  /** By agent, in order: what the main agent wrote to it while it worked, and what it was woken with. */
  to: Map<string, (Item & { said: string; read: boolean })[]>;
  /** By the asking agent's item, in order: its questions to the main agent. */
  asked: Map<string, Item<ToolPayload>[]>;
}
/** `name` null = the main agent. `seen` = who read the file since. */
interface Changed { id: string; name: string | null; run: string | null; seen: Set<string> }
/** So that nothing goes round for ever: how often one is woken in an answer, and how often it asks. */
/** From before, in the note with a message. */
const MOST_NAMED = 12;
export const MOST_WAKES = 3;
export const MOST_QUESTIONS = 3;
/** How often the main agent writes to one that works. An answer to its question always gets through. */
export const MOST_MESSAGES = 6;
/** How long one waits for the main agent's answer. */
export const ANSWER_MS = 5 * 60_000;
/** Looking costs tokens, and waiting costs none. */
const LOOK_AGAIN_MS = 60_000;
export const AGENTS_TOOL = `mcp__${USER_SERVER}__agents`;
const NO_ANSWER = `The main agent has not answered in ${ANSWER_MS / 60_000} minutes. Go on without it: do what doesn't depend on it, or take what you would take. Say in your answer which of the two. If its answer still comes while you work, you get it beside a step.`;
const ANSWERED = "The main agent answered. Its message stands beside this result; go on with it.";
/** What needs the result of what: a start waits while one of another kind works. All others go beside any. */
const PART: Readonly<Record<string, number>> = { planner: 1, debugger: 1, coder: 2, "ui-designer": 2, "module-writer": 2, tester: 3, reviewer: 3 };
const DECIDE = "Decide it yourself, and say in your answer what you took and why.";
/** What a chat's own agent goes on with after a message, without a new one of the user. */
const GOES_ON: ReadonlySet<RunSource> = new Set(["restart_continue", "limit_resume", "idle_compact", "delegated_result", "auto"]);
const GONE = "This agent is not there any more. Reload the page.";
const wakeWith = (agentId: string | null) => (agentId !== null && isOurs(agentId) ? `${START_AGENTS}, agentId ${agentId}` : `SendMessage, \`to\` = ${agentId}`);
/** It was to be woken, but that never began. */
const wasRefused = ({ payload: { result } }: { payload: HelperPayload }) => /^(Blocked: |\{"success":false)/.test(result ?? "");
const STOP = `${APP_SAYS} the user stopped you. Do nothing more. Say in two sentences what is done and what is not.`;

export interface HelperDeps {
  db: DatabaseSync;
  store: ChatStore;
  bus: ChatBus;
  changes: Changes;
  rulesOf: (projectId: string) => number;
  /** Which side goes first when both change, from what the team wrote down. */
  orderOf?: (projectId: string, repo: string) => PartLine["order"];
  runs: () => Pick<RunManager, "dispatch"> & Partial<Pick<RunManager, "tellMain">>;
  answerMs?: number;
  /** The user switched questions off: one that would be asked about waits instead. */
  quiet?: () => boolean;
  /** The user switched questions off, whatever else agents may do: helpers ask nobody. */
  alone?: () => boolean;
}
/** A question that is with the main agent, or on the way. */
interface Open {
  threadId: string;
  item: HelperItem;
  agentId: string;
  /** Lets the helper go on, when it waits. */
  go: ((said: string) => void) | null;
  reminded: boolean;
}

/**
 * The agents a chat's own agent starts, in every chat. Claude Code lets the user talk to none of them, but each of its
 * calls comes by here first: that is where it gets what the user wrote to it, and where it is stopped. What it is told
 * is only text: whether a call is allowed is decided elsewhere, with or without it.
 *
 * They work beside the main agent, and the two write to each other: what it writes to one that works stands in its own
 * calls of SendMessage, what one asks in the helper's calls of `ask_main`. One that is done is woken; each time is an item
 * of its own, with the same `agentId`. A question that got no answer goes along with the helper's answer.
 */
export class HelperDesk {
  private readonly deps: HelperDeps;
  /** Claude Code's name for a helper → its item. */
  private readonly known = new Map<string, string>();
  /** Claude Code's name for a helper → its first call, for as long as it is not known whose it is. */
  private readonly firstCalls = new Map<string, string>();
  /** Who changed a file last, by chat and path. */
  private readonly changedLast = new Map<string, Changed>();
  /** What one is told at its next step about files it changed, by chat and agent, then by path. */
  private readonly news = new Map<string, Map<string, string>>();
  /** Who was told once that somebody else changed a file. */
  private readonly warned = new Set<string>();
  /** How a helper was when the pages were told last. */
  private readonly told = new Map<string, string>();
  private off: (() => void) | undefined;
  /** When a main agent looked last how far they are. */
  private readonly looked = new Map<string, number>();
  /** By the helper's call. */
  private readonly open = new Map<string, Open>();

  constructor(deps: HelperDeps) {
    this.deps = deps;
  }

  /** Call once at start-up, after the chats have recovered. Agents that were cut off read nothing any more. */
  start(): void {
    const { bus, db } = this.deps;
    const onEvent = (e: ChatEvent) => this.heard(e);
    bus.on("event", onEvent);
    this.off = () => bus.off("event", onEvent);
    const left = db.prepare("SELECT DISTINCT i.* FROM items i JOIN helper_notes n ON n.item_id = i.id JOIN threads t ON t.id = i.thread_id WHERE n.state = 'waits' AND n.text IS NOT NULL AND i.status <> 'running' AND t.archived_at IS NULL AND t.deleted_at IS NULL").all() as Row[];
    for (const r of left) this.passOnSoon(itemFromRow(r) as HelperItem);
  }
  close(): void {
    this.off?.();
  }

  /** Before each call of a chat. */
  check(threadId: string, call: ToolCall): { block: string } | { note: string } | null {
    if (typeof call.input.wakes === "string") {
      const block = this.mayWake(threadId, call.input.wakes, call.callId);
      if (block !== null) return { block };
    }
    if (call.helper === null && (call.tool === "Agent" || call.tool === "Task")) {
      const block = this.mayStart(threadId, String(call.input.subagent_type ?? ""), call.callId);
      if (block !== null) return { block };
    }
    if (call.tool === MESSAGE && typeof call.input.to === "string") {
      if (isOurs(call.input.to)) return { block: `Blocked: this one is not Claude Code's. Go on with it with ${START_AGENTS}, and give its agentId there.` };
      const block = this.mayWrite(threadId, call.input.to, call.callId);
      return block === null ? null : { block };
    }
    const item = call.helper === null ? null : this.itemOf(threadId, call);
    if (call.tool === ASK_MAIN) {
      const block = this.mayAsk(item);
      if (block !== null) return { block };
      if (call.callId !== undefined && call.helperId !== undefined) this.open.set(call.callId, { threadId, item: item!, agentId: call.helperId, go: null, reminded: false });
    }
    if (item) {
      const waiting = this.notes(item.id).filter((n) => n.state === "waits" || n.text === null);
      if (waiting.some((n) => n.text === null)) {
        if (call.tool !== HAND_BACK) {
          this.deps.db.prepare("UPDATE helper_notes SET state = 'read' WHERE item_id = ? AND text IS NULL").run(item.id);
          return { block: STOP };
        }
      } else if (waiting.length > 0) {
        this.deps.db.prepare("UPDATE helper_notes SET state = 'read' WHERE item_id = ? AND state = 'waits'").run(item.id);
        this.changed();
        const said = waiting.map((n) => n.text).join("\n\n");
        // With its answer it would be gone, and nothing done about it.
        if (call.tool === HAND_BACK) return { block: `Not yet. ${USER_WRITES} ${said}\n\nDo that first, then hand back your answer.` };
        return { note: `${USER_WRITES} ${said}` };
      }
    }
    return this.sameFile(threadId, call);
  }

  /**
   * Two may change one file, each its own part. Whoever comes after another one's change reads the file again first, so
   * that nothing is written over; and the one before hears of it at its next step. In between, Claude Code itself
   * refuses a change to a file that is not any more as it was read.
   */
  private sameFile(threadId: string, call: ToolCall): { block: string } | { note: string } | null {
    if (call.helper !== null && call.helperId === undefined) return null;
    const me = call.helperId ?? MAIN;
    const mine = `${threadId}\n${me}`;
    /** Only when the step goes ahead: a refused one keeps what is to be told. */
    const told = () => {
      const news = this.news.get(mine);
      this.news.delete(mine);
      return news === undefined || news.size === 0 ? null : { note: [...news.values()].join("\n") };
    };
    const given = [call.input.file_path, call.input.notebook_path].find((p): p is string => typeof p === "string" && p !== "");
    if (given === undefined) return told();
    const path = pathOf(given, call.cwd);
    const key = `${threadId}\n${path}`;
    const last = this.changedLast.get(key);
    if (call.tool === "Read") {
      last?.seen.add(me);
      this.news.get(mine)?.delete(path);
    }
    if (!CHANGES_FILES.has(call.tool)) return told();
    const other = last !== undefined && last.id !== me && this.works(threadId, last) ? last : null;
    const again = `${mine}\n${path}\n${other?.id}`;
    // Of one whose program doesn't tell what it reads nobody would ever know: it hears it once.
    if (other && !other.seen.has(me) && !(call.readsUnseen && this.warned.delete(again))) {
      if (call.readsUnseen) this.warned.add(again);
      return { block: `Blocked, only until you read it again: ${this.whoIs(other)} just changed this file. Read it with Read, then make your change beside theirs: change only your own part with Edit, and leave what they wrote. If both of you need the same lines, leave theirs and say so in your answer.` };
    }
    const run = this.runNow(threadId);
    const now = { id: me, name: call.helper, run, seen: new Set([me]) };
    this.changedLast.set(key, now);
    if (other) {
      const theirs = `${threadId}\n${other.id}`;
      this.news.set(theirs, (this.news.get(theirs) ?? new Map<string, string>()).set(path, `${APP_SAYS} ${this.whoIs(now)} also changes ${path}, which you changed before. Read it again before you change it or build on it, and leave their part.`));
    }
    return told();
  }
  private whoIs({ id, name }: Pick<Changed, "id" | "name">): string {
    const item = this.known.get(id);
    const it = item === undefined ? undefined : (this.deps.store.getItem(item)?.payload as HelperPayload | undefined);
    return name === null ? "the main agent" : `another agent (${it ? fullName(it) : name}${it?.task ? `, “${it.task}”` : ""})`;
  }

  // ---------- between the main agent and one it started ----------

  /** Each time it worked, the first one first. */
  private times(threadId: string, agentId: string): HelperItem[] {
    return (this.deps.db.prepare("SELECT * FROM items WHERE thread_id = ? AND type = 'subagent' AND json_extract(payload_json, '$.agentId') = ? ORDER BY position").all(threadId, agentId) as Row[]).map(itemFromRow) as HelperItem[];
  }

  of(threadId: string, agentId: string): { name: string; firstCall: string } | null {
    const [first] = this.times(threadId, agentId);
    return first?.nativeId == null || first.parentItemId !== null ? null : { name: first.payload.name, firstCall: first.nativeId };
  }

  private runNow(threadId: string): string | null {
    return (this.deps.db.prepare("SELECT id FROM runs WHERE thread_id = ? AND status IN ('starting', 'running', 'waiting') ORDER BY ordinal DESC LIMIT 1").get(threadId) as { id: string } | undefined)?.id ?? null;
  }

  /**
   * One that works now, of which this one may need the result: tests want the finished code, and code the finished fix.
   * Who only reads can't get in anybody's way.
   */
  private unfinished(threadId: string, name: string, callId: string | undefined): HelperItem | null {
    const part = PART[name];
    if (part === undefined) return null;
    const agents = (this.deps.store.getThread(threadId)?.agentSnapshot as SessionAgent | null)?.helpers ?? [];
    const reads = (who: string) => agents.find((h) => h.name === who)?.uses.every((u) => u !== "change" && u !== "commands") === true;
    if (reads(name)) return null;
    return this.running(threadId).find((h) => h.parentItemId === null && h.nativeId !== callId && PART[h.payload.name] !== undefined && PART[h.payload.name] !== part && !reads(h.payload.name)) ?? null;
  }

  /** Nobody is there to be asked. Null = yes. */
  private mayStart(threadId: string, name: string, callId: string | undefined): string | null {
    const other = (this.deps.store.startedBy(threadId) ?? "user") === "user" && this.deps.quiet?.() !== true ? null : this.unfinished(threadId, name, callId);
    return other && `Blocked: ${fullName(other.payload)} still works, and one of the two needs the result of the other. Start this when it is done; you are told then. Until then do something else, or end your turn.`;
  }

  /** The user says if two may work at the same time where one may need the result of the other. Null = nothing to ask. */
  asksFirst(threadId: string, { tool, input, helper, callId }: ToolCall): { words: string; reason: string } | null {
    if ((tool !== "Agent" && tool !== "Task") || helper !== null || typeof input.wakes === "string") return null;
    const other = this.unfinished(threadId, String(input.subagent_type ?? ""), callId);
    if (other === null) return null;
    const { who } = nameFromWork(String(input.description ?? ""));
    const title = (this.deps.store.getThread(threadId)?.agentSnapshot as SessionAgent | null)?.helpers.find((h) => h.name === input.subagent_type)?.title ?? String(input.subagent_type);
    const name = fullName({ title, who });
    return { words: `start ${name} now`, reason: `${fullName(other.payload)} still works. ${name} may see work that is only half done. If you say no, it starts when the other one is done.` };
  }

  /** To one that works. Null = yes. */
  private mayWrite(threadId: string, agentId: string, callId: string | undefined): string | null {
    const times = this.times(threadId, agentId);
    const last = times.at(-1);
    if (!last) return "Blocked: this agent is not there any more. Start a new one.";
    if (this.notes(last.id).some((n) => n.text === null)) return `Blocked: the user stopped ${fullName(last.payload)}. Don't go on with its work unless they ask for it.`;
    if ([...this.open.values()].some((o) => o.threadId === threadId && o.agentId === agentId)) return null;
    const sent = (this.letters(threadId).to.get(agentId) ?? []).filter((m) => m.runId === last.runId && m.nativeId !== callId && m.status !== "failed");
    return sent.length < MOST_MESSAGES ? null : `Blocked: you wrote ${MOST_MESSAGES} times to ${fullName(last.payload)} in this answer, and that is the most. Let it finish; you are told when it is done.`;
  }

  /** All of a chat read once: a chat with a hundred agents has thousands of steps to look through. */
  private letters(threadId: string, agents = this.agents(threadId)): Letters {
    const calls = (this.deps.db.prepare("SELECT * FROM items WHERE thread_id = ? AND type = 'tool_call' AND json_extract(payload_json, '$.tool') IN (?, ?) ORDER BY position").all(threadId, MESSAGE, ASK_MAIN) as Row[]).map(itemFromRow) as Item<ToolPayload>[];
    const to: Letters["to"] = new Map();
    const asked: Letters["asked"] = new Map();
    const put = <T>(all: Map<string, T[]>, key: string, one: T) => void (all.get(key)?.push(one) ?? all.set(key, [one]));
    for (const i of [...agents, ...calls].sort((a, b) => a.position - b.position)) {
      if (i.type === "subagent") {
        const { agentId, woken, prompt, result } = i.payload as HelperPayload;
        if (agentId !== undefined && woken && !result?.startsWith("Blocked: ")) put(to, agentId, { ...i, said: prompt, read: true });
        continue;
      }
      const { tool, input, arrived } = i.payload as ToolPayload;
      if (tool === MESSAGE) put(to, String(input.to), { ...i, said: String(input.message ?? ""), read: arrived === true });
      else if (i.parentItemId !== null && (i.status === "completed" || i.status === "running")) put(asked, i.parentItemId, i as Item<ToolPayload>);
    }
    return { to, asked };
  }

  /** A helper asks. The main agent gets it now; resolves with what the helper reads. */
  async ask(threadId: string, callId: string, question: string, waits: boolean): Promise<string> {
    const open = this.open.get(callId);
    const { payload } = open?.item ?? {};
    const told = open !== undefined && (this.deps.runs().tellMain?.(threadId, `${APP_SAYS} ${fullName(payload!)} (${open.agentId}) asks you while it works${payload!.task === "" ? "" : ` on “${payload!.task}”`}:\n${question.trim()}\nAnswer it with SendMessage (\`to\` = ${open.agentId}), from what you know. What only the user can decide, ask them first. ${waits ? "It waits for you, but only a few minutes." : "It goes on meanwhile."}`) ?? false);
    if (!told) {
      this.open.delete(callId);
      return KEPT;
    }
    this.changed();
    if (!waits) return "The main agent has it. Go on with what doesn't depend on it; the answer comes beside one of your next steps. If you are done before that, hand back your answer and say what waits for this: you are woken with it.";
    let timer: NodeJS.Timeout | undefined;
    const said = await new Promise<string>((go) => {
      open.go = go;
      timer = setTimeout(() => go(NO_ANSWER), this.deps.answerMs ?? ANSWER_MS).unref();
    });
    clearTimeout(timer);
    open.go = null;
    return said;
  }

  /** Those of a helper that wait go on. */
  private letGo(itemId: string, said: string): boolean {
    const waiting = [...this.open.values()].filter((o) => o.item.id === itemId && o.go !== null);
    for (const o of waiting) o.go!(said);
    return waiting.length > 0;
  }

  /** What the main agent wrote is on its way to that one. */
  private answered(threadId: string, agentId: string): void {
    for (const [callId, o] of this.open) {
      if (o.threadId !== threadId || o.agentId !== agentId) continue;
      this.open.delete(callId);
      o.go?.(ANSWERED);
    }
  }

  /** Null = yes. */
  private mayWake(threadId: string, agentId: string, callId: string | undefined): string | null {
    const run = this.runNow(threadId);
    const all = this.times(threadId, agentId);
    // The item of this call can be there already, and that of another one after it. One that was refused never began.
    const own = all.findIndex((i) => i.nativeId === callId);
    const times = (own === -1 ? all : all.slice(0, own)).filter((i) => !i.payload.result?.startsWith("Blocked: "));
    const last = times.at(-1);
    if (!last) return "Blocked: this agent is not there any more. Start a new one.";
    if (last.status === "running") return `Blocked: ${fullName(last.payload)} still works. Its answer comes by itself.`;
    if (last.runId === run && this.wasStopped(last.id) && !this.wroteSince(last)) return `Blocked: the user stopped ${fullName(last.payload)}. Don't go on with its work unless they ask for it.`;
    if (times.filter((i) => i.payload.woken && i.runId === run).length >= MOST_WAKES) return `Blocked: ${fullName(last.payload)} was woken ${MOST_WAKES} times in this answer, and that is the most. Finish it yourself, or tell the user what is still open.`;
    // From here on its calls belong to the new time.
    this.known.delete(agentId);
    this.firstCalls.delete(agentId);
    return null;
  }

  private mayAsk(item: HelperItem | null): string | null {
    if (this.deps.alone?.() === true) return ALONE;
    if (item === null) return `Blocked: only an agent that the main agent started asks it. ${DECIDE}`;
    if (item.parentItemId !== null) return `Blocked: the agent that started you waits for you, so it can't answer. ${DECIDE}`;
    const { threadId, runId, payload } = item;
    const letters = this.letters(threadId);
    const asked = (payload.agentId === undefined ? [item] : this.times(threadId, payload.agentId)).filter((i) => i.runId === runId).flatMap((i) => this.questions(letters, i.id, undefined));
    return asked.length < MOST_QUESTIONS ? null : `Blocked: you asked ${MOST_QUESTIONS} times, and that is the most. ${DECIDE}`;
  }

  /** What it asked the main agent, and what that one wrote after it. */
  private questions({ to, asked }: Letters, itemId: string, agentId: string | undefined): Question[] {
    const wrote = agentId === undefined ? [] : (to.get(agentId) ?? []).filter((m) => m.status !== "failed");
    return (asked.get(itemId) ?? []).flatMap(({ nativeId, position, payload }) => {
      const q = payload.input.question;
      if (typeof q !== "string" || q.trim() === "") return [];
      const answer = wrote.find((m) => m.position > position);
      return [{ question: q.trim(), answer: answer ? { id: answer.id, said: answer.said } : null, waits: nativeId !== null && this.open.get(nativeId)?.go != null }];
    });
  }

  /** The answer is about to end, or (`working`) the main agent only pauses, and a helper still waits for a word of it. */
  ending(threadId: string, working = false): string | null {
    if (working) {
      const waiting = [...this.open.values()].filter((o) => o.threadId === threadId && o.go !== null && !o.reminded);
      for (const o of waiting) o.reminded = true;
      return waiting.length === 0 ? null : `${APP_SAYS} ${[...new Set(waiting.map((o) => `${fullName(o.item.payload)} (${o.agentId})`))].join(" and ")} asked you something and waits. It only hears what you send with SendMessage. Answer it now, then end your turn.`;
    }
    const run = this.runNow(threadId);
    if (run === null) return null;
    const agents = this.agents(threadId);
    const all = agents.filter((i) => i.status === "completed" && i.runId === run && i.payload.agentId !== undefined);
    if (all.length === 0) return null;
    const letters = this.letters(threadId, agents);
    const open = all.filter((i) => agents.findLast((o) => o.payload.agentId === i.payload.agentId && !o.payload.result?.startsWith("Blocked: "))?.id === i.id).flatMap((i) => this.questions(letters, i.id, i.payload.agentId).filter((q) => q.answer === null).map((q) => `- ${fullName(i.payload)} (${i.payload.agentId}): ${q.question}`));
    return open.length === 0 ? null : `${APP_SAYS} an agent you started asked you something and got no answer:\n${open.join("\n")}\nIf its work is not done without that, wake it with the answer (SendMessage, \`to\` = what stands in brackets; ${START_AGENTS} with it as agentId when it begins with “own-”). If it is settled another way, end your answer.`;
  }

  /** For the agent that started it, once one is back: what it asks, and which words in between were the user's. */
  back(threadId: string, callId: string): string | null {
    const item = this.deps.db.prepare("SELECT id, parent_item_id AS parent, json_extract(payload_json, '$.title') AS title, json_extract(payload_json, '$.who') AS who, json_extract(payload_json, '$.agentId') AS agentId FROM items WHERE thread_id = ? AND native_id = ? AND type = 'subagent'").get(threadId, callId) as { id: string; parent: string | null; title: string; who: string | null; agentId: string | null } | undefined;
    if (!item || item.parent !== null) return null;
    const read = this.notes(item.id).filter((n) => n.state === "read");
    const said = read.flatMap((n) => n.text ?? []);
    const asks = item.agentId === null ? [] : this.questions(this.letters(threadId), item.id, item.agentId).filter((q) => q.answer === null);
    const who = `${fullName(item)}${item.agentId === null ? "" : ` (${item.agentId})`}`;
    return [asks.length === 0 ? "" : `${APP_SAYS} ${who} is done and asks you:\n${asks.map((q) => `- ${q.question}`).join("\n")}\nAnswer from what you know. What only the user can decide, ask them first. Then wake it with the answer (${wakeWith(item.agentId)}).`, said.length === 0 ? "" : `${APP_SAYS} while ${who} worked, the user wrote to it: ${said.join("\n\n")}`, read.some((n) => n.text === null) ? `${APP_SAYS} the user stopped ${who} before it was done. Don't start its work again unless they ask for it.` : "", item.who === null ? "" : `The user sees this agent as “${fullName(item)}”.`].filter(Boolean).join("\n\n") || null;
  }

  /** For the main agent, to look how far they are. */
  tool(threadId: string): OwnTool {
    return {
      name: "agents",
      about: "See how far the agents are that work for you: what each does now, for how long, which files it changed. Only when you need it, for example because the user asks. Not to wait for them: you are told when one is done.",
      takes: {},
      run: async () => {
        const last = this.looked.get(threadId) ?? 0;
        if (Date.now() - last < LOOK_AGAIN_MS) throw new OwnToolError("You looked a moment ago. Don't wait by looking: do something else or end your turn, you are told when one is done.");
        this.looked.set(threadId, Date.now());
        return this.progress(threadId);
      },
    };
  }

  private progress(threadId: string): string {
    const all = this.list(threadId).filter((h) => h.parentId === null && (h.state === "working" || h.state === "needs"));
    if (all.length === 0) return "No agent works for you right now.";
    return all
      .map((h) => {
        const { agentId, actions, lastAction } = (this.deps.store.getItem(h.id) as HelperItem).payload;
        const minutes = Math.floor((Date.now() - Date.parse(h.startedAt)) / 60_000);
        const asks = h.asked.find((a) => a.answer === null);
        return `- ${h.title}${agentId === undefined ? "" : ` (${agentId})`}, “${h.task}”: ${minutes < 1 ? "less than a minute" : `${minutes} min`}, ${actions} steps. ${h.state === "needs" ? "It waits for the user." : asks ? `It asked you: ${asks.question}` : (lastAction ?? "It thinks.")}${h.files.length === 0 ? "" : ` Changed so far: ${h.files.join(", ")}.`}`;
      })
      .join("\n");
  }

  /** After a long chat was shortened: those that still work for it. */
  shortened(threadId: string): string | null {
    const all = this.running(threadId).filter((h) => h.parentItemId === null && h.payload.agentId !== undefined);
    return all.length === 0 ? null : `Still at work for you, you are told when they are done: ${all.map((h) => `${fullName(h.payload)} (${h.payload.agentId}), “${h.payload.task}”`).join("; ")}.`;
  }

  /** Those from earlier answers, with the next message: each goes on where it was, so nobody new has to begin with a short story. */
  earlier(threadId: string, /** The chat's agent has Claude Code's own. */ claude = true): string | null {
    const last = new Map<string, HelperItem>();
    for (const h of (this.deps.db.prepare("SELECT * FROM items WHERE thread_id = ? AND type = 'subagent' AND parent_item_id IS NULL AND json_extract(payload_json, '$.agentId') IS NOT NULL ORDER BY position").all(threadId) as Row[]).map(itemFromRow) as HelperItem[]) {
      if (h.status === "running" || wasRefused(h) || (!claude && !isOurs(h.payload.agentId!))) continue;
      last.delete(h.payload.agentId!);
      last.set(h.payload.agentId!, h);
    }
    if (last.size === 0) return null;
    const ids = [...last.keys()].slice(-MOST_NAMED);
    const ways = [ids.some((id) => !isOurs(id)) ? "SendMessage (`to` = its id)" : "", ids.some(isOurs) ? `${START_AGENTS} (agentId = its id${ids.every(isOurs) ? "" : ", for ids that begin with “own-”"})` : ""].filter(Boolean).join(" or ");
    const how = (h: HelperItem) => (h.status === "completed" ? "done" : h.status === "cancelled" ? "stopped in the middle" : "broke off");
    const lines = [...last].slice(-MOST_NAMED).map(([agentId, h]) => `- ${fullName(h.payload)} (${agentId}), ${how(h)}: “${h.payload.task}”`);
    return `${APP_SAYS} these agents are from before, and each still knows all it read and did:\n${lines.join("\n")}\nWhen the work now goes on with what one of them did, or repeats it, or the user wants it to go on, write to that one with ${ways} instead of starting a new one. Start a new one only for other work, or when somebody else should look at it.`;
  }

  /** One that is a process of its own, to go on with. Null = it never got so far. */
  conversation(threadId: string, agentId: string): Earlier | null {
    const all = this.times(threadId, agentId).map((i) => i.payload);
    const last = all.findLast((p) => p.session !== undefined);
    if (last?.session === undefined || last.model === undefined) return null;
    const counted = all.filter((p) => p.session === last.session);
    const tokens = new Map<string, ModelTokens>();
    for (const t of counted.flatMap((p) => p.tokens ?? [])) {
      const have = tokens.get(t.model);
      tokens.set(t.model, have ? { model: t.model, input: have.input + t.input, output: have.output + t.output, cacheWritten: have.cacheWritten + t.cacheWritten, cacheRead: have.cacheRead + t.cacheRead, dollars: have.dollars + t.dollars } : t);
    }
    return { name: last.name, model: last.model, session: last.session, dollars: counted.reduce((sum, p) => sum + (p.dollars ?? 0), 0), tokens: [...tokens.values()] };
  }

  private works(threadId: string, { id: helperId, name, run }: Changed): boolean {
    if (name === null) return run !== null && run === this.runNow(threadId);
    const id = this.known.get(helperId);
    if (id !== undefined) return this.deps.store.getItem(id)?.status === "running";
    return this.running(threadId).some((h) => h.payload.name === name);
  }

  private itemOf(threadId: string, { helper, helperId, callId, startedBy }: ToolCall): HelperItem | null {
    const { db, store } = this.deps;
    let id = helperId === undefined ? undefined : this.known.get(helperId);
    if (id === undefined && startedBy !== undefined) id = (db.prepare("SELECT id FROM items WHERE thread_id = ? AND native_id = ? AND type = 'subagent'").get(threadId, startedBy) as { id: string } | undefined)?.id;
    const parentOf = db.prepare("SELECT parent_item_id AS id FROM items WHERE thread_id = ? AND native_id = ? AND parent_item_id IS NOT NULL");
    for (const call of [callId, helperId === undefined ? undefined : this.firstCalls.get(helperId)]) if (id === undefined && call !== undefined) id = (parentOf.get(threadId, call) as { id: string } | undefined)?.id;
    if (id === undefined) {
      // The call can be here before the message it is in; at the next one it is known. With only one of its kind there is no doubt.
      if (helperId !== undefined && callId !== undefined && !this.firstCalls.has(helperId)) this.firstCalls.set(helperId, callId);
      const [only, ...more] = this.running(threadId).filter((h) => h.payload.name === helper);
      return more.length === 0 ? (only ?? null) : null;
    }
    if (helperId !== undefined) {
      this.known.set(helperId, id);
      this.firstCalls.delete(helperId);
    }
    return store.getItem(id) as HelperItem | null;
  }

  private running(threadId: string): HelperItem[] {
    return (this.deps.db.prepare("SELECT * FROM items WHERE thread_id = ? AND type = 'subagent' AND status = 'running' ORDER BY position").all(threadId) as Row[]).map(itemFromRow) as HelperItem[];
  }
  /** All of a chat, in the order they were started. */
  private agents(threadId: string): HelperItem[] {
    return this.deps.store.allOfType(threadId, "subagent") as HelperItem[];
  }

  private notes(itemId: string): NoteRow[] {
    return this.deps.db.prepare("SELECT id, text, state, created_at FROM helper_notes WHERE item_id = ? ORDER BY rowid").all(itemId) as NoteRow[];
  }

  // ---------- the user ----------

  /** Twice is once. */
  async tell(threadId: string, commandId: string, itemId: string, given: string): Promise<void> {
    const { db } = this.deps;
    const text = given.trim();
    if (text === "") throw new AppError("bad_request", "Write something first.");
    if (text.length > MAX_NOTE) throw new AppError("bad_request", "This is too long. Make it shorter, or write it in the chat.");
    const item = this.item(threadId, itemId);
    const made = db.prepare("INSERT INTO helper_notes (id, thread_id, item_id, text, state, created_at) VALUES (?, ?, ?, ?, 'waits', ?) ON CONFLICT (id) DO NOTHING").run(commandId, threadId, itemId, text, new Date().toISOString());
    if (made.changes === 0) return;
    try {
      // It may have ended a moment ago.
      if (this.item(threadId, itemId).status !== "running") await this.passOn(item);
      // Nothing it does would come by here before the main agent answers.
      else if (this.letGo(itemId, `No answer of the main agent yet; if one comes, you get it beside a step. ${USER_WRITES} ${text}`)) db.prepare("UPDATE helper_notes SET state = 'read' WHERE id = ?").run(commandId);
    } catch (err) {
      // It is still in the box, to send again.
      db.prepare("DELETE FROM helper_notes WHERE id = ?").run(commandId);
      throw err;
    }
    this.changed();
  }

  stop(threadId: string, itemId: string): void {
    if (this.item(threadId, itemId).status !== "running") return;
    // It waits for those it started, so they stop first.
    for (const h of this.running(threadId)) if (h.parentItemId === itemId) this.stop(threadId, h.id);
    this.deps.db.prepare("INSERT INTO helper_notes (id, thread_id, item_id, text, state, created_at) VALUES (?, ?, ?, NULL, 'waits', ?) ON CONFLICT (id) DO NOTHING").run(`stop:${itemId}`, threadId, itemId, new Date().toISOString());
    if (this.letGo(itemId, STOP)) this.deps.db.prepare("UPDATE helper_notes SET state = 'read' WHERE item_id = ? AND text IS NULL").run(itemId);
    this.changed();
  }

  private item(threadId: string, itemId: string): HelperItem {
    const item = this.deps.store.getItem(itemId) as HelperItem | null;
    if (!item || item.threadId !== threadId || item.type !== "subagent") throw new AppError("not_found", GONE);
    return item;
  }

  /** What it never read goes to the main agent. */
  private async passOn(item: HelperItem): Promise<void> {
    const { db, store, runs } = this.deps;
    const { threadId, payload, runId } = item;
    for (const n of this.notes(item.id)) {
      if (n.state !== "waits" || n.text === null) continue;
      db.prepare("UPDATE helper_notes SET state = 'passed on' WHERE id = ?").run(n.id);
      const message = { commandId: `note:${n.id}`, threadId, text: `Resume ${fullName(payload)} (“${payload.task}”) with this: ${n.text}` };
      try {
        // The user stopped the whole chat: it waits there for them, and starts nothing.
        if (item.status === "cancelled" && runId !== null && store.getRun(runId)?.stopRequestedAt != null) {
          store.sendMessage({ ...message, status: "queued" });
          store.holdQueued(threadId);
        } else await runs().dispatch(message);
      } catch (err) {
        db.prepare("UPDATE helper_notes SET state = 'waits' WHERE id = ?").run(n.id);
        throw err;
      }
      this.changed();
    }
  }
  private passOnSoon(item: HelperItem): void {
    this.passOn(item).catch((err: unknown) => console.error("could not pass on what the user wrote to an agent", err));
  }

  /** A stop counts once it met a call; one that came too late stopped nothing. */
  private wasStopped(itemId: string): boolean {
    return this.deps.db.prepare("SELECT 1 FROM helper_notes WHERE item_id = ? AND text IS NULL AND state = 'read'").get(itemId) !== undefined;
  }

  /** The user wrote in the same answer after they stopped it, so they may want it back. */
  private wroteSince({ id, runId }: HelperItem): boolean {
    return this.deps.db.prepare("SELECT 1 FROM items WHERE run_id = ? AND type = 'user_message' AND created_at > (SELECT created_at FROM helper_notes WHERE id = ?)").get(runId, `stop:${id}`) !== undefined;
  }

  private changed(): void {
    this.deps.changes.tell("helpers");
  }

  private heard(e: ChatEvent): void {
    if (e.type === "run.upserted" || e.type === "thread.upserted") {
      if (this.deps.db.prepare("SELECT 1 FROM threads WHERE id = ? AND part_of IS NOT NULL").get(e.threadId)) this.changed();
      return;
    }
    if (e.type !== "item.upserted") return;
    const item = e.payload;
    if (item.type === "file_change" ? item.parentItemId !== null : (item.type === "approval_request" || item.type === "user_input_request") && (item.payload as { helper?: string | null } | null)?.helper) return this.changed();
    if (item.type === "tool_call") {
      const { tool, input, arrived } = item.payload as ToolPayload;
      if (tool === MESSAGE && item.status === "completed" && !arrived) this.answered(item.threadId, String(input.to));
      if (tool === MESSAGE || tool === ASK_MAIN) this.changed();
      return;
    }
    if (item.type !== "subagent") return;
    // Woken with what it asked for.
    const { woken, agentId } = item.payload as HelperPayload;
    if (woken && agentId !== undefined && item.status === "running" && !this.told.has(item.id)) this.answered(item.threadId, agentId);
    // It is saved at everything it does; the list only shows how it stands.
    const { dollars } = item.payload as HelperPayload;
    const mark = `${item.status} ${dollars}`;
    if (this.told.get(item.id) === mark) return;
    if (item.status === "running") this.told.set(item.id, mark);
    else {
      this.told.delete(item.id);
      this.letGo(item.id, NO_ANSWER);
      for (const [callId, o] of this.open) if (o.item.id === item.id) this.open.delete(callId);
      // For Claude Code it ended like any other.
      if (item.status === "completed" && this.wasStopped(item.id)) queueMicrotask(() => void this.deps.store.upsertItem({ id: item.id, threadId: item.threadId, runId: item.runId!, type: "subagent", status: "cancelled", payload: item.payload }));
      this.passOnSoon(item as HelperItem);
    }
    this.changed();
  }

  // ---------- for the page ----------

  overview(threadId: string): { asks: AskLine[]; helpers: HelperLine[]; parts: PartLine[] } {
    const { db, store } = this.deps;
    if (!store.getThread(threadId)) throw threadNotFound();
    const { asks } = this.asks(threadId);
    const { projectId } = store.getThread(threadId)!;
    const given = db.prepare("SELECT w.to_thread AS id, w.repo, w.merge_first AS first, w.merge_why AS why, r.requested_at AS at FROM repo_work w LEFT JOIN runs r ON r.id = w.run_id WHERE w.from_thread = ? ORDER BY w.rowid").all(threadId) as { id: string; repo: string; first: "first" | "after" | null; why: string | null; at: string | null }[];
    const parts = store.partsOf(threadId).flatMap((id): PartLine[] => {
      const there = store.getThread(id);
      if (!there || there.deletedAt !== null) return [];
      const mine = given.filter((g) => g.id === id);
      const repo = mine[0]?.repo ?? store.getProject(there.projectId)?.title ?? there.title;
      const times = mine.flatMap(({ at }) => (at === null ? [] : [{ at, askId: (asks.findLast((a) => a.startedAt <= at) ?? asks[0])?.id ?? "" }]));
      const said = mine.findLast((g) => g.first !== null);
      const order: PartLine["order"] = said ? { first: said.first === "first" ? "part" : "main", why: said.why ?? "" } : there.projectId === projectId ? null : (this.deps.orderOf?.(projectId, repo) ?? null);
      const problem = there.worktreeState === "failed" ? ((db.prepare("SELECT error_text AS text FROM runs WHERE thread_id = ? AND status = 'failed' ORDER BY ordinal DESC LIMIT 1").get(id) as { text: string | null } | undefined)?.text ?? null) : null;
      return [{ threadId: id, agent: store.agentOf(id) === id, repo, projectId: there.projectId, worktreeState: there.worktreeState, problem, branch: there.branch, order, title: there.title, runState: there.runState, badge: there.badge, ...(there.waitsFor === undefined ? {} : { waitsFor: there.waitsFor }), given: times, helpers: this.started(id) }];
    });
    const helpers = this.started(threadId);
    const used = new Set([...helpers.map((h) => h.askId), ...parts.flatMap((p) => p.given.map((g) => g.askId))]);
    // Of the others only the newest: what stands there before any agent is started.
    return { asks: asks.filter((a, i) => used.has(a.id) || (used.size === 0 && i === asks.length - 1)), helpers, parts };
  }

  /** Without those that were refused: they never began. */
  private started(threadId: string): HelperLine[] {
    const refused = new Set((this.deps.db.prepare("SELECT id FROM items WHERE thread_id = ? AND type = 'subagent' AND status = 'failed' AND json_extract(payload_json, '$.actions') = 0 AND json_extract(payload_json, '$.result') LIKE 'Blocked: %'").all(threadId) as { id: string }[]).map((r) => r.id));
    return this.list(threadId).filter((h) => !refused.has(h.id));
  }

  /** The messages of a chat, and for each of its runs which one it is for. */
  private asks(threadId: string): { asks: AskLine[]; askOf: Map<string, string> } {
    const runs = this.deps.db
      .prepare("SELECT r.id, r.source, r.model, CASE WHEN r.status = 'failed' AND r.error_class = 'usage_limit' THEN 'interrupted' ELSE r.status END AS status, COALESCE(r.started_at, r.requested_at) AS began, r.completed_at AS ended, i.text, EXISTS (SELECT 1 FROM repo_work w WHERE w.run_id = r.id) AS given FROM runs r LEFT JOIN items i ON i.id = r.user_item_id WHERE r.thread_id = ? AND r.status <> 'queued' ORDER BY r.ordinal")
      .all(threadId) as { id: string; source: RunSource; model: string | null; status: RunStatus; began: string; ended: string | null; text: string | null; given: number }[];
    const asks: AskLine[] = [];
    const askOf = new Map<string, string>();
    for (const r of runs) {
      const state = r.status === "waiting" ? "needs" : r.status === "completed" ? "done" : r.status === "failed" ? "failed" : r.status === "starting" || r.status === "running" ? "working" : "stopped";
      const last = asks.at(-1);
      if (last && GOES_ON.has(r.source) && r.given === 0) Object.assign(last, { state, endedAt: r.ended, model: r.model ?? last.model });
      else asks.push({ id: r.id, source: r.source, text: (r.text ?? "").trim().slice(0, 300), model: r.model, state, startedAt: r.began, endedAt: r.ended });
      askOf.set(r.id, asks.at(-1)!.id);
    }
    return { asks, askOf };
  }

  /** All of a chat, in the order they were started. */
  list(threadId: string): HelperLine[] {
    const { db, store } = this.deps;
    const items = this.agents(threadId);
    if (items.length === 0) return [];
    const letters = this.letters(threadId, items);
    const folder = store.getThread(threadId)?.worktreePath ?? null;
    const files = new Map<string, Set<string>>();
    for (const r of db.prepare("SELECT parent_item_id AS id, text FROM items WHERE thread_id = ? AND type = 'file_change' AND parent_item_id IS NOT NULL AND status <> 'failed' ORDER BY position").all(threadId) as { id: string; text: string | null }[]) if (r.text !== null) files.set(r.id, (files.get(r.id) ?? new Set()).add(inside(r.text, folder)));
    const asking = this.asking(threadId);
    const { askOf } = this.asks(threadId);
    const known = new Set(items.map((h) => h.id));
    const kinds = new Map<string, number>();
    /** One that is woken is the same agent, so it keeps its number. */
    const names = new Map<string, number>();
    for (const { payload } of items) if (!payload.woken) kinds.set(payload.title, (kinds.get(payload.title) ?? 0) + 1);
    const seen = new Map<string, number>();
    return items.map((h): HelperLine => {
      const { name, title, who, task, model, dollars, tokens, endedAt, agentId, woken } = h.payload;
      const n = (woken && agentId !== undefined && names.get(agentId)) || (seen.get(title) ?? 0) + 1;
      if (!woken) seen.set(title, n);
      if (agentId !== undefined) names.set(agentId, n);
      const next = agentId === undefined ? undefined : items.find((o) => o.position > h.position && o.payload.agentId === agentId && o.payload.woken && !o.payload.result?.startsWith("Blocked: "));
      const before = woken && agentId !== undefined ? items.findLast((o) => o.position < h.position && o.payload.agentId === agentId && !wasRefused(o)) : undefined;
      const questions = this.questions(letters, h.id, agentId);
      const asked = questions.map((q) => ({ question: q.question, answer: q.answer?.said ?? null, waits: q.waits }));
      const answers = new Set(questions.map((q) => q.answer?.id));
      const told = agentId === undefined ? [] : (letters.to.get(agentId) ?? []).filter((m) => m.type === "tool_call" && m.status !== "failed" && m.position > h.position && (next === undefined || m.position < next.position) && !answers.has(m.id)).map((m) => ({ text: m.said, read: m.read }));
      const running = h.status === "running";
      const state = running ? ([h.id, title, name].some((x) => asking.has(x)) ? "needs" : "working") : h.status === "cancelled" ? "stopped" : h.status === "failed" ? "failed" : "done";
      return { id: h.id, parentId: h.parentItemId !== null && known.has(h.parentItemId) ? h.parentItemId : null, askId: askOf.get(h.runId ?? "") ?? "", name, woken: woken === true, before: before?.id ?? null, ...(woken && wasRefused(h) ? { refused: true as const } : {}), asked, told, title: who ? fullName(h.payload) : (kinds.get(title) ?? 0) > 1 ? `${title} ${n}` : title, task, model: model ?? tokens?.[0]?.model ?? null, state, ...(state === "working" && h.payload.lastAction?.startsWith(WAITS) ? { waits: true as const } : {}), startedAt: h.createdAt, endedAt: running ? null : (endedAt ?? null), tokens: tokens?.reduce((all, t) => all + t.input + t.output + t.cacheWritten + t.cacheRead, 0) ?? null, dollars, files: [...(files.get(h.id) ?? [])] };
    });
  }

  /** Who waits for the user: by its item, or only by its title while its call is not known yet. */
  private asking(threadId: string): Set<string> {
    const open = this.deps.db
      .prepare(`SELECT json_extract(a.payload_json, '$.helper') AS title, (SELECT c.parent_item_id FROM items c WHERE c.run_id = a.run_id AND c.native_id = a.native_id AND c.parent_item_id IS NOT NULL LIMIT 1) AS id
                FROM items a WHERE a.thread_id = ? AND a.status = 'pending' AND a.type IN ('approval_request', 'user_input_request')`)
      .all(threadId) as { title: string | null; id: string | null }[];
    return new Set(open.flatMap(({ title, id }) => id ?? title ?? []));
  }

  view(threadId: string, itemId: string): HelperView {
    const { store, rulesOf } = this.deps;
    const item = this.item(threadId, itemId);
    const thread = store.getThread(threadId)!;
    const own = (thread.agentSnapshot as SessionAgent | null)?.helpers?.find((h) => h.name === item.payload.name);
    const plannedAt = store.allOfType(threadId, "proposed_plan").find((p) => (p.payload as { state?: string }).state === "started")?.createdAt;
    const notes = this.notes(itemId);
    return {
      ...this.list(threadId).find((h) => h.id === itemId)!,
      rules: rulesOf(thread.projectId),
      hadPlan: plannedAt !== undefined && plannedAt < item.createdAt,
      never: own?.never ?? [],
      ask: own?.ask ?? [],
      notes: this.everyTime(item).flatMap((t) => this.notes(t.id).flatMap((n) => (n.text === null ? [] : [{ id: n.id, helperId: t.id, text: n.text, state: n.state, at: n.created_at }]))),
      stopping: item.status === "running" && notes.some((n) => n.text === null),
    };
  }

  /** Itself, what it said and did, what was asked for it, and what the main agent wrote to it. */
  items(threadId: string, itemId: string): Item[] {
    const all = this.everyTime(this.item(threadId, itemId)).flatMap((t) => this.itemsOf(t));
    // Two times in one answer have the same messages.
    return [...new Map(all.map((i) => [i.id, i])).values()].sort((a, b) => a.position - b.position);
  }

  /** An agent that was resumed is one agent: all its times, the first one first. */
  private everyTime(item: HelperItem): HelperItem[] {
    const { agentId } = item.payload;
    return agentId === undefined ? [item] : this.times(item.threadId, agentId).filter((t) => t.id === item.id || !wasRefused(t));
  }

  private itemsOf({ id: itemId, runId, payload }: HelperItem): Item[] {
    return (this.deps.db
      .prepare(`SELECT * FROM items WHERE run_id = ? AND (id = ? OR parent_item_id = ? OR (type IN ('approval_request', 'user_input_request') AND native_id IN (SELECT native_id FROM items WHERE parent_item_id = ?)) OR (type = 'tool_call' AND json_extract(payload_json, '$.tool') = ? AND json_extract(payload_json, '$.input.to') = ?)) ORDER BY position`)
      .all(runId, itemId, itemId, itemId, MESSAGE, payload.agentId ?? "") as Row[]).map(itemFromRow);
  }
}

const inside = (path: string, folder: string | null) => (folder !== null && path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path);
