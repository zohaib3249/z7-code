import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, resolve, sep } from "node:path";
import { whoAnswers } from "../../../shared/providers.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { Question } from "../../../shared/work.ts";
import type { ApprovalChoice, ApprovalPayload, Item } from "../chats/types.ts";
import { pathsOf } from "../guardrails/rules.ts";
import { readCommandLine, unquoted } from "../guardrails/shell.ts";
import type { ChatStore } from "../chats/store.ts";
import { asCommand } from "../later/running.ts";
import { AppError } from "../lib/errors.ts";
import { realPath } from "../lib/realPath.ts";
import type { ProviderEvent, SessionAgent } from "../providers/types.ts";
import type { Team } from "../team.ts";
import { SERVERS } from "../servers/agents.ts";
import { kindOf } from "./kinds.ts";
import { readOnly } from "./readOnly.ts";
import { withoutPattern } from "../guardrails/looks.ts";

export type AskEvent = Extract<ProviderEvent, { type: "approval.requested" }>;
/** What the card says. */
export type AskAbout = Required<Pick<ApprovalPayload, "words" | "why" | "guardrail" | "always" | "limit" | "helper">>;
export interface AskAnswer {
  /** `answer` = to a question, with `answers`. */
  choice: ApprovalChoice | "answer";
  answers?: Record<string, string[]>;
  text?: string;
}

/** Something the user allowed for good in one chat. */
export interface Allowance {
  id: number;
  words: string;
  /** The first action it was given for, in plain words. */
  example: string;
  createdAt: string;
}

/** What Claude has to ask about, who already said yes, and the record of it in the Inbox. */
/** Nothing else goes on in the chat before the user answered. */
export const waitsForAnswer = (model = ""): string => `${whoAnswers(model)} waits for an answer. Answer it first, or say that it should decide.`;

export class Asks {
  private readonly db: DatabaseSync;
  private readonly store: ChatStore;
  private readonly team: Pick<Team, "guard" | "decisions" | "changes">;
  /** Where a chat may read without a card, outside of its own folder. */
  readable: (threadId: string, path: string) => boolean = () => false;
  /** The user switched questions off. */
  quiet: () => boolean = () => false;
  /** What a yes for good would be kept as. Open cards don't outlive the app. */
  private readonly keys = new Map<string, string>();

  constructor(deps: { db: DatabaseSync; store: ChatStore; team: Pick<Team, "guard" | "decisions" | "changes"> }) {
    this.db = deps.db;
    this.store = deps.store;
    this.team = deps.team;
  }

  /**
   * Null = go ahead without asking. Claude Code asks about much more than our guardrails do; what they have nothing
   * against, inside the chat's own folder, is what the user already agreed to with the way of working. `refuse` = a
   * guardrail says never, and why.
   */
  look(threadId: string, asked: AskEvent, agent: SessionAgent | null): AskAbout | { refuse: string } | null {
    const e = this.placed(threadId, asked);
    const call = { tool: e.tool, input: e.input, cwd: e.cwd, helper: e.helper, ...(e.above === undefined ? {} : { above: e.above }) };
    const verdict = this.team.guard.check(threadId, call, agent, { again: true });
    if (verdict.decision === "block" && !verdict.limit) return { refuse: verdict.reason };
    if (verdict.decision === "allow" && this.team.guard.free.all) return null;
    const kind = kindOf(e.tool, e.input, e.cwd);
    const mine = this.kindKey(kind.key, verdict.decision === "ask" ? verdict.title : null, e.blockedPath);
    const thread = this.store.getThread(threadId);
    if (!verdict.limit) {
      if (verdict.decision === "allow" && this.onlyReads(threadId, e)) return null;
      if (verdict.decision === "ask" || e.blockedPath !== null) {
        if (this.isAllowed(threadId, mine)) return null;
      } else if (verdict.decision === "allow" && thread?.runtimeMode === "auto-accept-edits" && staysInside(e, this.own(threadId, e.cwd))) return null;
      // The check before every call only lets through what reads.
      else if (verdict.decision === "allow" && thread?.interactionMode === "plan" && readOnly(e.tool, e.input) === null) return null;
      else if (this.isAllowed(threadId, mine)) return null;
    }
    const described = typeof e.input.description === "string" && e.input.description.trim() !== "" ? e.input.description.trim() : null;
    const outside = e.blockedPath === null ? null : `It reaches outside this chat's folder, to ${e.blockedPath}.`;
    return {
      words: verdict.words,
      why: verdict.limit ? verdict.reason : ([described && !/[.!?]$/.test(described) && (outside || verdict.unsure) ? `${described}.` : described, outside, verdict.unsure].filter(Boolean).join(" ") || null),
      guardrail: verdict.decision === "ask" && !verdict.limit ? verdict.title : null,
      always: verdict.limit || e.tool === SERVERS ? null : kind.words,
      limit: verdict.limit ?? null,
      helper: e.helper === null ? null : (agent?.helpers.find((h) => h.name === e.helper)?.title ?? e.helper),
    };
  }

  /** The card is in the chat; now it is in the Inbox too. */
  opened(item: { id: string; threadId: string }, asked: AskEvent, about: AskAbout): string {
    const e = this.placed(item.threadId, asked);
    const { limit, words, why, guardrail, always } = about;
    if (always !== null) this.keys.set(item.id, this.kindKey(kindOf(e.tool, e.input, e.cwd).key, guardrail, e.blockedPath));
    const base = { key: item.id, threadId: item.threadId, title: titleOf(about) };
    return limit
      ? this.team.decisions.open({ ...base, kind: "limit", details: limit }).id
      : this.team.decisions.open({ ...base, kind: "allow", details: { tool: e.tool, input: e.input, words, why, guardrail, always } }).id;
  }

  /** The same for a question. */
  asked(item: { id: string; threadId: string }, questions: readonly Question[], helper: string | null): string {
    const [first] = questions;
    const title = questions.length === 1 && first!.question.length <= 120 ? first!.question : `${helper ?? whoAnswers(this.store.getThread(item.threadId)?.model ?? "")} has ${questions.length === 1 ? "a question" : `${questions.length} questions`}`;
    return this.team.decisions.open({ kind: "question", key: item.id, threadId: item.threadId, title, details: { questions: [...questions] } }).id;
  }

  /** The user answers a question in the message box. The same `commandId` again is the same answer. */
  async replyTo(decisionId: string, answer: { answers: Record<string, string[]>; text: string }, commandId: string): Promise<void> {
    await this.team.decisions.answer(decisionId, answer, commandId);
  }
  wasReply(commandId: string): boolean {
    return this.team.decisions.isAnswer(commandId);
  }

  closed(itemId: string, reason: string): void {
    this.keys.delete(itemId);
    this.team.decisions.close(itemId, reason);
  }

  closedAll(threadId: string, reason: string): void {
    this.team.decisions.closeThread(threadId, reason);
  }

  /** The Inbox and the chat answer through the same record. */
  answerWith(answer: (threadId: string, itemId: string, given: AskAnswer) => Promise<void>): void {
    this.team.decisions.handle("allow", (d, given) => answer(d.threadId!, d.key, given));
    this.team.decisions.handle("question", (d, given) => answer(d.threadId!, d.key, { choice: "answer", ...given }));
    this.team.decisions.handle("limit", (d, given) => answer(d.threadId!, d.key, given));
  }

  /** What the answer means from now on. */
  remember(item: Item<ApprovalPayload>, { choice }: AskAnswer): void {
    if (choice === "more") this.team.guard.more(item.threadId);
    if (choice !== "chat") return;
    const key = this.keys.get(item.id);
    const { always, words = "" } = item.payload;
    if (key === undefined || always == null) throw new AppError("bad_request", "This can only be allowed once.");
    this.db
      .prepare("INSERT INTO chat_allowances (thread_id, kind, words, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (thread_id, kind) DO NOTHING")
      .run(item.threadId, key, JSON.stringify({ words: always, example: words }), new Date().toISOString());
    this.team.changes.tell("allowances");
  }

  list(threadId: string): Allowance[] {
    return (this.db.prepare("SELECT id, words, created_at FROM chat_allowances WHERE thread_id = ? ORDER BY id").all(threadId) as { id: number; words: string; created_at: string }[]).map((r) => ({ id: r.id, ...(JSON.parse(r.words) as { words: string; example: string }), createdAt: r.created_at }));
  }

  /** Twice is fine. */
  takeBack(threadId: string, id: number): void {
    this.db.prepare("DELETE FROM chat_allowances WHERE thread_id = ? AND id = ?").run(threadId, id);
    this.team.changes.tell("allowances");
  }

  /**
   * Claude Code asks before it reads outside of what it was given, but doesn't say that this is why. The user decides
   * that, also in a chat that only looks. In a chat without a repo that is every read it asks about.
   */
  private placed(threadId: string, asked: AskEvent): AskEvent {
    const given = asCommand(asked, this.store.getThread(threadId)?.worktreePath ?? asked.cwd);
    const own = this.own(threadId, given.cwd);
    const e = given.blockedPath !== null && within(given.blockedPath, own) ? { ...given, blockedPath: null } : given;
    if (e.blockedPath !== null || !["Read", "Grep", "Glob"].includes(e.tool)) return e;
    const thread = this.store.getThread(threadId);
    const { file_path: file, path, pattern } = e.input;
    const at = typeof file === "string" ? file : resolve(e.cwd, typeof path === "string" ? path : "", e.tool === "Glob" && typeof pattern === "string" ? pattern : "");
    const full = resolve(e.cwd, at);
    if (thread?.projectId !== WITHOUT_REPO && within(full, own)) return e;
    return { ...e, blockedPath: typeof file === "string" ? dirname(full) : typeof path === "string" ? resolve(e.cwd, path) : full };
  }

  /** The chat's folder, those on its list and the one for scripts, where it works without asking. */
  private own(threadId: string, cwd: string): string[] {
    const all = this.store.foldersOf(threadId);
    return [...(all.length === 0 ? [cwd] : all), ...this.team.guard.scriptsOf(threadId)];
  }

  /** It reads in the user's repos and their copies, and does nothing else. */
  private onlyReads(threadId: string, { tool, input, cwd, blockedPath }: AskEvent): boolean {
    if (!["Read", "Grep", "Glob", "Bash"].includes(tool) || readOnly(tool, input) !== null) return false;
    // What a name stands for can't be read from the line.
    if (typeof input.command === "string" && /[$`]|\{[^}\s]*(,|\.\.)/.test(unquoted(input.command))) return false;
    const whole = typeof input.command === "string" ? readCommandLine(input.command) : null;
    if (whole?.commands.some((c) => c.writes.some((w) => w !== "/dev/null"))) return false;
    // That it changes nothing is known from above; here it is only about where.
    const line = whole && { ...whole, commands: whole.commands.map((c) => ({ ...withoutPattern(c), writes: [] })) };
    const paths = pathsOf({ tool, input, cwd, line });
    // The pattern of a search can lead away from the folder it names.
    const pattern = tool === "Glob" && typeof input.pattern === "string" ? input.pattern : null;
    if (pattern?.includes("..")) return false;
    if (pattern !== null) paths.push({ path: resolve(cwd, typeof input.path === "string" ? input.path : "", pattern), changes: false });
    const own = [cwd, ...this.own(threadId, cwd)];
    const fine = (path: string) => this.readable(threadId, path) || within(path, own);
    return paths.length > 0 && paths.every((p) => fine(p.path)) && (blockedPath === null || fine(blockedPath));
  }

  /** A yes to "pnpm add" under one guardrail is not a yes to it under another, nor to a path outside. */
  private kindKey(kind: string, guardrail: string | null, blockedPath: string | null): string {
    return [kind, guardrail ?? "", blockedPath ?? ""].join("\n");
  }

  private isAllowed(threadId: string, key: string): boolean {
    return this.db.prepare("SELECT 1 FROM chat_allowances WHERE thread_id = ? AND kind = ?").get(threadId, key) !== undefined;
  }
}

/** "Install papaparse?" */
export function titleOf({ words, limit }: Pick<AskAbout, "words" | "limit">): string {
  if (limit) return "This chat used its time. Go on?";
  const packages = /^run (?:npm|pnpm|yarn|bun|pip3?|brew) (?:add|install|i) (.+)$/.exec(words)?.[1]?.split(" ").filter((w) => !w.startsWith("-"));
  if (packages && packages.length > 0 && packages.every((p) => /^[\w@/.^~=-]+$/.test(p))) return `Install ${packages.join(", ")}?`;
  const verb = words.split(" ")[0]!;
  const what: Record<string, string> = { run: "Run this command?", change: "Change this file?", read: "Read this file?", search: "Search here?", open: "Open this page?" };
  return what[verb] ?? `${words[0]!.toUpperCase()}${words.slice(1)}?`;
}

const within = (path: string, folders: readonly string[]) => folders.map(realPath).some((f) => realPath(path) === f || realPath(path).startsWith(f + sep));

/** Nothing it names and may change is outside the chat's folders. */
function staysInside({ tool, input, cwd }: AskEvent, folders: readonly string[]): boolean {
  const line = typeof input.command === "string" ? readCommandLine(input.command) : null;
  const fine = [cwd, ...folders, ...folders.map(realPath), tmpdir(), "/tmp", "/private/tmp", "/dev/null"];
  return pathsOf({ tool, input, cwd, line }).every(({ path, changes }) => !changes || fine.some((f) => path === f || path.startsWith(f.endsWith(sep) ? f : f + sep)));
}
