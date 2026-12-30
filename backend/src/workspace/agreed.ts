import type { Agreed, AgreedRow } from "../../../shared/work.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { Item, QuestionPayload, ToolPayload } from "../chats/types.ts";
import { AppError } from "../lib/errors.ts";
import { whoAnswers } from "../../../shared/providers.ts";
import { waitsForAnswer } from "../runs/asks.ts";
import type { RunManager } from "../runs/RunManager.ts";
import { AGREE, LEAVE_OUT } from "../tools/chatTools.ts";
import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";
import { YOU_DECIDE } from "../../../shared/modes.ts";
import { MEMORY } from "../memory/tool.ts";
import { CHAT_NOTES, decision } from "./chatNotes.ts";
import type { Chats } from "./chats.ts";

/** For the chat's own agent, in every mode. */
export const DECISIONS_TEXT = `# Decisions
You keep the list of decisions beside the chat. You, your helpers and other chats build on it later, so it has to be true.
- Record with ${AGREE}, when it is decided, what shapes the work: what the user says in their own words, and what you or a helper chose where another way was possible (how it is built, a name, a format, what stays as it is). Answers to mcp__user__ask are recorded by themselves. Leave out steps, findings and small things.
- Before you plan or change something, check what was decided about it with ${CHAT_NOTES}, and in other chats of this repo with ${MEMORY}. A decision of the user holds until they change it; if it no longer fits, say so and ask.
- When something changes, record every decision that is different because of it again, under the same question.`;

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
        // What the agent made of it, it notes itself.
        if ((item.payload as QuestionPayload).notAsked) continue;
        for (const row of answersOf(item as Item<QuestionPayload>)) rows.set(keyOf(row.question), row);
        continue;
      }
      const { tool, input } = item.payload as ToolPayload;
      if (item.status !== "completed") continue;
      if (tool === LEAVE_OUT) leftOut.push(...lines(input.what).filter((l) => !leftOut.includes(l)));
      else {
        const [question = "", answer = ""] = [oneLine(input.question), oneLine(input.answer)];
        const before = rows.get(keyOf(question));
        if (question !== "" && answer !== "") rows.set(keyOf(question), { itemId: item.id, questionId: null, question: before?.question ?? question, options: before?.options ?? [], multiple: before?.multiple ?? false, answer, left: false, by: input.by === "user" ? "user" : input.by === "you" ? "agent" : null, why: oneLine(input.why) || null });
      }
    }
    return { rows: [...rows.values()], leftOut };
  }

  tools(threadId: string): OwnTool[] {
    return [
      {
        name: "agree",
        about: "Record a decision: something the user wrote in their own words, or something you chose where another way was possible. Not answers to mcp__user__ask, which are recorded by themselves. The user sees the list beside the chat, and plans are written from it. The same question again replaces the earlier answer.",
        always: true,
        takes: { question: "What was open, as a short question, for example: Which rows?", answer: "What it is now, in one short sentence", by: 'Who decided it: "user" or "you"' },
        mayTake: { why: "The reason, in one short sentence" },
        run: async ({ question = "", answer = "", by }) => {
          if (by !== "user" && by !== "you") throw new OwnToolError('`by` is "user" or "you".');
          const before = this.get(threadId).rows.find((r) => keyOf(r.question) === keyOf(question));
          if (by === "you" && before?.by === "user" && !before.left && before.answer !== null && keyOf(before.answer) !== keyOf(answer)) throw new OwnToolError(`The user decided this: "${before.answer}". It is not yours to change. Tell them what speaks against it and ask.`);
          const near = this.related(threadId, `${question} ${answer}`).filter((r) => r !== before && keyOf(r.question) !== keyOf(question));
          return near.length === 0 ? "Noted." : `Noted. These may hang together with it. Does each still hold? Note one that is different now again; one of the user's they have to change.\n${near.map(decided).join("\n")}`;
        },
      },
      {
        name: "leave_out",
        about: "Record what is not part of this work, so nobody expects it.",
        always: true,
        takes: { what: "In a few words, one per line" },
        run: async () => "Noted.",
      },
    ];
  }

  /** Those that share words with a text, the nearest first. */
  private related(threadId: string, text: string): AgreedRow[] {
    const words = wordsOf(text);
    return this.get(threadId)
      .rows.flatMap((row) => {
        const n = row.answer === null ? 0 : [...wordsOf(`${row.question} ${row.answer} ${row.why ?? ""}`)].filter((w) => words.has(w)).length;
        return n === 0 ? [] : [{ row, n }];
      })
      .sort((a, b) => b.n - a.n)
      .slice(0, MOST_RELATED)
      .map((x) => x.row);
  }

  /** The same as lines, for whoever looks something up. */
  about(threadId: string, text: string): string {
    return this.related(threadId, text).map(decided).join("\n");
  }

  /** Beside a message of the user: what was decided about the same thing. "" = nothing. */
  note(threadId: string, text: string): string {
    const near = this.related(threadId, text);
    return near.length === 0 ? "" : `From Z7 Code: Already decided in this chat, and maybe about the same:\n${near.map(decided).join("\n")}\nKeep to it. If this message changes one, note it again with ${AGREE}, and check what hangs together with it.`;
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
    await this.deps.runs().dispatch({ commandId, threadId, text: `${row.by === "agent" ? "I decided this differently." : "I changed my answer."}\n\n${row.question}\nBefore: ${row.answer}\nNow: ${now}` });
    const payload =
      questionId === null
        ? { ...(item.payload as ToolPayload), input: { ...(item.payload as ToolPayload).input, answer: now, by: "user", why: "" } }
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
    return { itemId: item.id, questionId: q.id, question: q.question, options: q.options, multiple: q.multiple, answer: words, left: words === YOU_DECIDE, by: "user", why: null };
  });
}

const MOST_RELATED = 5;
/** Words that say nothing about what a text is about. */
const EMPTY = new Set("about after also back been before change changes code does done each every file files first from have here into just know like list look make more much need next once only open other over please same should show some such than that them then there these they this those time under until want well were what when where which while will with work would your".split(" "));
/** Without the end of the plural, so "columns" finds "column". */
const wordsOf = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => !EMPTY.has(w)).map((w) => w.replace(/s$/, "")));
const decided = (r: AgreedRow) => `- ${decision(r)}`;

const oneLine = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const lines = (v: unknown) => (typeof v === "string" ? v.split("\n").map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "").trim()).filter(Boolean) : []);
const keyOf = (question: string) => question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
