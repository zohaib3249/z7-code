import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { Decision, DecisionKind, DecisionKinds, DecisionRow } from "./types.ts";

type Row = Record<string, string | null>;
type Handler<K extends DecisionKind> = (decision: Decision<K>, answer: DecisionKinds[K]["answer"]) => void | Promise<void>;

export interface NewDecision<K extends DecisionKind> {
  kind: K;
  key: string;
  threadId?: string | null;
  projectId?: string | null;
  title: string;
  details: DecisionKinds[K]["details"];
}

/** Most dangerous first; the oldest first within one kind. */
const ORDER: readonly DecisionKind[] = ["allow", "limit", "question", "auto", "do", "note", "reply", "review", "plan", "ticket"];
const RANK = `CASE d.kind ${ORDER.map((k, i) => `WHEN '${k}' THEN ${i}`).join(" ")} ELSE ${ORDER.length} END`;

const ALREADY = "This was already answered, here or in another tab.";
const NOT_FOUND = "This decision is no longer in the list. Reload the page to see what is open.";

/**
 * Everything that waits for the user. Each write is one synchronous statement, so it can be called between
 * two events of a running answer, also inside another transaction.
 */
export class Decisions {
  private readonly db: DatabaseSync;
  private readonly changes: Changes;
  private readonly handlers = new Map<DecisionKind, Handler<DecisionKind>>();

  constructor(db: DatabaseSync, changes: Changes) {
    this.db = db;
    this.changes = changes;
  }

  /** Call once at start-up: an answer that was being carried out when the app closed is asked again. */
  recover(): void {
    this.db.prepare("UPDATE decisions SET status = 'open', answer_json = NULL, command_id = NULL, answered_at = NULL WHERE status = 'answering'").run();
  }

  /** Who carries out the answers of this kind. If it throws, the decision is open again and the user sees the message. */
  handle<K extends DecisionKind>(kind: K, handler: Handler<K>): void {
    if (this.handlers.has(kind)) throw new Error(`answers of kind ${kind} already have a handler`);
    this.handlers.set(kind, handler as unknown as Handler<DecisionKind>);
  }

  /** The same key twice is the same decision; the first one stays as it is. */
  open<K extends DecisionKind>(input: NewDecision<K>): Decision<K> {
    const made = this.db
      .prepare(
        `INSERT INTO decisions (id, kind, key, thread_id, project_id, title, details_json, status, created_at)
         VALUES (?, ?, ?, ?, COALESCE(?, (SELECT project_id FROM threads WHERE id = ?)), ?, ?, 'open', ?)
         ON CONFLICT (key) DO NOTHING RETURNING *`,
      )
      .get(randomUUID(), input.kind, input.key, input.threadId ?? null, input.projectId ?? null, input.threadId ?? null, input.title, JSON.stringify(input.details), new Date().toISOString()) as Row | undefined;
    if (made) this.changes.tell("decisions");
    return (made ? fromRow(made) : this.byKey(input.key)!) as Decision<K>;
  }

  get(id: string): Decision | null {
    const row = this.db.prepare("SELECT * FROM decisions WHERE id = ?").get(id) as Row | undefined;
    return row ? fromRow(row) : null;
  }

  byKey(key: string): Decision | null {
    const row = this.db.prepare("SELECT * FROM decisions WHERE key = ?").get(key) as Row | undefined;
    return row ? fromRow(row) : null;
  }

  /** Was this click an answer to something? */
  isAnswer(commandId: string): boolean {
    return this.db.prepare("SELECT 1 FROM decisions WHERE command_id = ?").get(commandId) !== undefined;
  }

  /** The open ones of the automations about a ticket or pull request; their keys begin with it. */
  about(subject: string): Decision[] {
    return (this.db.prepare("SELECT * FROM decisions WHERE status IN ('open', 'answering') AND substr(key, 1, ?) = ? ORDER BY created_at DESC, rowid DESC").all(subject.length + 1, `${subject}|`) as Row[]).map(fromRow);
  }

  /** One of them has a chat already. */
  hasChat(subject: string): boolean {
    return this.db.prepare("SELECT 1 FROM decisions WHERE thread_id IS NOT NULL AND substr(key, 1, ?) = ? LIMIT 1").get(subject.length + 1, `${subject}|`) !== undefined;
  }

  /** Something in it was changed by the user before they answered. */
  rewrite<K extends DecisionKind>(id: string, details: DecisionKinds[K]["details"]): void {
    this.tellIf(this.db.prepare("UPDATE decisions SET details_json = ? WHERE id = ? AND status = 'open'").run(JSON.stringify(details), id));
  }

  /** A chat was started for it. */
  link(key: string, threadId: string): void {
    this.db.prepare("UPDATE decisions SET thread_id = ? WHERE key = ?").run(threadId, key);
  }

  /** Nobody has to answer this any more. No effect once it is answered. */
  close(key: string, reason: string): void {
    this.tellIf(this.db.prepare("UPDATE decisions SET status = 'gone', gone_reason = ?, answered_at = ? WHERE key = ? AND status IN ('open', 'answering')").run(reason, new Date().toISOString(), key));
  }

  /** The same for everything a chat still waits for. */
  closeThread(threadId: string, reason: string): void {
    this.tellIf(this.db.prepare("UPDATE decisions SET status = 'gone', gone_reason = ?, answered_at = ? WHERE thread_id = ? AND status IN ('open', 'answering')").run(reason, new Date().toISOString(), threadId));
  }

  /** It was settled somewhere else, for example in the chat; no handler is called. */
  answered<K extends DecisionKind>(key: string, answer: DecisionKinds[K]["answer"]): void {
    this.tellIf(this.db.prepare("UPDATE decisions SET status = 'answered', answer_json = ?, answered_at = ? WHERE key = ? AND status IN ('open', 'answering')").run(JSON.stringify(answer), new Date().toISOString(), key));
  }

  /** The user's answer. Only the first one counts; the same `commandId` again (a lost connection) is not a second one. */
  async answer(id: string, answer: unknown, commandId: string): Promise<Decision> {
    const found = this.get(id);
    if (!found) throw new AppError("not_found", NOT_FOUND);
    const checked = checkAnswer(found, answer);
    const claimed = this.db
      .prepare("UPDATE decisions SET status = 'answering', answer_json = ?, command_id = ?, answered_at = ? WHERE id = ? AND status = 'open' RETURNING *")
      .get(JSON.stringify(checked), commandId, new Date().toISOString(), id) as Row | undefined;
    if (!claimed) {
      const now = this.db.prepare("SELECT * FROM decisions WHERE id = ?").get(id) as Row;
      if (now.command_id === commandId && now.status !== "gone") return fromRow(now);
      throw new AppError("conflict", now.status === "gone" ? (now.gone_reason ?? ALREADY) : ALREADY);
    }
    this.changes.tell("decisions");
    try {
      const handler = this.handlers.get(found.kind);
      if (!handler) throw new Error(`nobody carries out answers of kind ${found.kind}`);
      await handler(fromRow(claimed), checked);
    } catch (err) {
      this.tellIf(this.db.prepare("UPDATE decisions SET status = 'open', answer_json = NULL, command_id = NULL, answered_at = NULL WHERE id = ? AND status = 'answering'").run(id));
      throw err;
    }
    this.tellIf(this.db.prepare("UPDATE decisions SET status = 'answered' WHERE id = ? AND status = 'answering'").run(id));
    return this.get(id)!;
  }

  /** What is open now, most dangerous first. */
  listOpen(limit = 500): DecisionRow[] {
    return this.rows(`d.status IN ('open', 'answering') ORDER BY ${RANK}, d.created_at, d.rowid LIMIT ?`, limit);
  }

  openCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM decisions WHERE status IN ('open', 'answering')").get() as { n: number }).n;
  }

  row(id: string): DecisionRow {
    const [found] = this.rows("d.id = ?", id);
    if (!found) throw new AppError("not_found", NOT_FOUND);
    return found;
  }

  private rows(where: string, arg: string | number): DecisionRow[] {
    const rows = this.db
      .prepare(`SELECT d.*, p.title AS repo, t.title AS chat FROM decisions d LEFT JOIN projects p ON p.id = d.project_id LEFT JOIN threads t ON t.id = d.thread_id WHERE ${where}`)
      .all(arg) as Row[];
    return rows.map((r) => ({ ...fromRow(r), repo: r.repo ?? null, chat: r.chat ?? null }));
  }

  private tellIf(result: { changes: number | bigint }): void {
    if (Number(result.changes) > 0) this.changes.tell("decisions");
  }
}

function fromRow(r: Row): Decision {
  return {
    id: r.id!,
    kind: r.kind as DecisionKind,
    key: r.key!,
    threadId: r.thread_id ?? null,
    projectId: r.project_id ?? null,
    title: r.title!,
    details: JSON.parse(r.details_json!),
    status: r.status as Decision["status"],
    answer: r.answer_json ? JSON.parse(r.answer_json) : null,
    goneReason: r.gone_reason ?? null,
    createdAt: r.created_at!,
    answeredAt: r.answered_at ?? null,
  } as Decision;
}

const CHOICES: Partial<Record<DecisionKind, readonly string[]>> = {
  allow: ["once", "chat", "no"],
  plan: ["start", "change", "no"],
  limit: ["more", "stop"],
  reply: ["send", "skip"],
  review: ["approve", "changes", "comment", "skip"],
  ticket: ["start", "skip"],
  note: ["yes", "no"],
  auto: ["yes", "no"],
  do: ["yes", "no"],
};
const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const isTextList = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 200 && v.every((x) => isText(x, 10_000));

function checkAnswer(decision: Decision, given: unknown): DecisionKinds[DecisionKind]["answer"] {
  const a = (typeof given === "object" && given !== null ? given : {}) as Record<string, unknown>;
  const unreadable = new AppError("bad_request", "The answer could not be read. Reload the page and answer again.");
  if (a.text !== undefined && !isText(a.text, 100_000)) throw unreadable;
  const text = typeof a.text === "string" && a.text.trim() !== "" ? { text: a.text } : {};
  if (decision.kind === "question") {
    const answers = (typeof a.answers === "object" && a.answers !== null ? a.answers : {}) as Record<string, unknown>;
    const known = decision.details.questions;
    if (Object.keys(answers).some((id) => !known.some((q) => q.id === id)) || !Object.values(answers).every(isTextList)) throw unreadable;
    const clean = answers as Record<string, string[]>;
    if (known.some((q) => !q.multiple && (clean[q.id]?.length ?? 0) > 1)) throw new AppError("bad_request", "Pick one answer for this question.");
    if (!("text" in text) && !Object.values(clean).some((list) => list.length > 0)) throw new AppError("bad_request", "Pick an answer or write your own.");
    return { answers: clean, ...text };
  }
  if (!CHOICES[decision.kind]?.includes(a.choice as string)) throw unreadable;
  if (decision.kind === "review") {
    if (!isTextList(a.commentIds) || a.commentIds.some((id) => !decision.details.comments.some((c) => c.id === id))) throw unreadable;
    // Emptied by the user: the drafted words must not come back.
    if ((a.draftIds !== undefined && !isTextList(a.draftIds)) || (a.headSha !== undefined && !isText(a.headSha, 100))) throw unreadable;
    return { choice: a.choice as "approve", commentIds: a.commentIds, ...(a.draftIds === undefined ? {} : { draftIds: a.draftIds as string[] }), ...(a.headSha === undefined ? {} : { headSha: a.headSha as string }), ...(typeof a.text === "string" ? { text: a.text } : {}), ...(a.withFix === true ? { withFix: true } : {}) };
  }
  if (decision.kind === "ticket") {
    const r = a.repo as Record<string, unknown> | undefined;
    if (r !== undefined && (typeof r !== "object" || r === null || ![r.host, r.owner, r.name].every((x) => isText(x, 200) && /^[\w.-]+$/.test(x)))) throw unreadable;
    const repo = r === undefined ? decision.details.repo : { host: r.host as string, owner: r.owner as string, name: r.name as string };
    if (a.choice === "start" && repo === null) throw new AppError("bad_request", "Pick the repo this belongs to first.");
    return { choice: a.choice as "start", ...(repo === null ? {} : { repo }) };
  }
  if (decision.kind === "note" && a.choice === "yes" && decision.details.yes === null) throw unreadable;
  return { choice: a.choice, ...text } as DecisionKinds["allow"]["answer"];
}
