import type { Agreed, AgreedRow } from "../../../shared/work.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { Item, QuestionPayload, ToolPayload } from "../chats/types.ts";
import { AppError } from "../lib/errors.ts";
import { whoAnswers } from "../../../shared/providers.ts";
import { waitsForAnswer } from "../runs/asks.ts";
import type { RunManager } from "../runs/RunManager.ts";
import { AGREE, LEAVE_OUT } from "../tools/chatTools.ts";
import { YOU_DECIDE } from "../../../shared/modes.ts";
import type { Chats } from "./chats.ts";

/** What the user and Claude settled in a chat. Read from its history, so it is there after a restart. */
export class Agreements {
  private readonly deps: { store: ChatStore; chats: Chats; runs: () => RunManager };

  constructor(deps: Agreements["deps"]) {
    this.deps = deps;
  }

  get(threadId: string): Agreed {
    if (!this.deps.store.getThread(threadId)) throw threadNotFound();
    // The same question again: its last answer, in its first place.
    const rows = new Map<string, AgreedRow>();
    const leftOut: string[] = [];
    for (const item of this.deps.store.notedItems(threadId, [AGREE, LEAVE_OUT])) {
      if (item.type === "user_input_request") {
        for (const row of answersOf(item as Item<QuestionPayload>)) rows.set(keyOf(row.question), row);
        continue;
      }
      const { tool, input } = item.payload as ToolPayload;
      if (item.status !== "completed") continue;
      if (tool === LEAVE_OUT) leftOut.push(...lines(input.what).filter((l) => !leftOut.includes(l)));
      else {
        const [question = "", answer = ""] = [oneLine(input.question), oneLine(input.answer)];
        const before = rows.get(keyOf(question));
        if (question !== "" && answer !== "") rows.set(keyOf(question), { itemId: item.id, questionId: null, question: before?.question ?? question, options: before?.options ?? [], multiple: before?.multiple ?? false, answer, left: false });
      }
    }
    return { rows: [...rows.values()], leftOut };
  }

  /** The user thinks again. Claude is told, so that what follows from it changes too. */
  async change(threadId: string, commandId: string, { itemId, questionId, answer }: { itemId: string; questionId: string | null; answer: string }): Promise<void> {
    const { store } = this.deps;
    const now = oneLine(answer);
    if (now === "") throw new AppError("bad_request", "Pick an answer or write your own.");
    const row = this.get(threadId).rows.find((r) => r.itemId === itemId && r.questionId === questionId);
    const item = store.getItem(itemId);
    if (!row || !item) throw new AppError("conflict", "This was changed meanwhile. Look at the list again.");
    if (row.answer === null) throw new AppError("conflict", `${whoAnswers(store.getThread(threadId)?.model ?? "")} still waits for this answer. Give it in the chat.`);
    if (now === row.answer) return;
    await this.deps.runs().dispatch({ commandId, threadId, text: `I changed my answer.\n\n${row.question}\nBefore: ${row.answer}\nNow: ${now}` });
    const payload =
      questionId === null
        ? { ...(item.payload as ToolPayload), input: { ...(item.payload as ToolPayload).input, answer: now } }
        : { ...(item.payload as QuestionPayload), answers: { ...(item.payload as QuestionPayload).answers, [questionId]: [now] } };
    store.upsertItem({ id: item.id, threadId, runId: item.runId!, type: item.type, status: item.status, payload });
  }

  /** From here on the chat plans, from what was settled. Asked twice it is one message. */
  async plan(threadId: string): Promise<void> {
    const { store, chats, runs } = this.deps;
    const thread = store.getThread(threadId);
    if (!thread) throw threadNotFound();
    if (runs().asking(threadId)) throw new AppError("conflict", waitsForAnswer(thread.model));
    // Clicked twice, or in two tabs.
    if (["running", "queued", "waiting"].includes(thread.runState)) return;
    const { rows, leftOut } = this.get(threadId);
    const last = store.latestOfType(threadId, "user_message");
    chats.set(threadId, "plan", thread.agentType);
    const agreed = rows.map((r) => `- ${r.question} ${r.left ? "You decide." : r.answer}`);
    await runs().dispatch({
      commandId: `plan-after:${last?.id ?? threadId}`,
      threadId,
      text: [agreed.length === 0 ? "Write the plan." : `Write the plan from what we agreed.\n\n${agreed.join("\n")}`, ...(leftOut.length === 0 ? [] : [`Not part of this: ${leftOut.join(", ")}`])].join("\n\n"),
    });
  }
}

function answersOf(item: Item<QuestionPayload>): AgreedRow[] {
  const { questions, answers, text, helper } = item.payload;
  // A helper asks about its own small job.
  if (helper !== null || item.status === "cancelled") return [];
  const own = oneLine(text);
  return questions.map((q, i) => {
    const picked = (answers?.[q.id] ?? []).join(", ");
    const words = answers === null ? null : picked === "" ? own : own !== "" && i === questions.length - 1 && questions.every((x) => (answers[x.id] ?? []).length > 0) ? `${picked}. ${own}` : picked;
    return { itemId: item.id, questionId: q.id, question: q.question, options: q.options, multiple: q.multiple, answer: words, left: words === YOU_DECIDE };
  });
}

const oneLine = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const lines = (v: unknown) => (typeof v === "string" ? v.split("\n").map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "").trim()).filter(Boolean) : []);
const keyOf = (question: string) => question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
