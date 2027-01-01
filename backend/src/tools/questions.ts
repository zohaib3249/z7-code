import type { Question } from "../../../shared/work.ts";
import { DIRECT, directQuestion, withDirectAnswer } from "./direct.ts";
import { ASK_USER, questionIn, withAnswer } from "./askUser.ts";

const CLAUDES = "AskUserQuestion";
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** What Claude, or one of its helpers, asks the user. Null = this call is no question. */
export function questionsOf(tool: string, input: Record<string, unknown>): Question[] | null {
  if (tool === ASK_USER) {
    const { question, choices, several } = questionIn(input);
    return [{ id: "1", question, options: choices, multiple: several }];
  }
  if (tool === DIRECT) return [directQuestion(input)];
  if (tool !== CLAUDES) return null;
  const given = Array.isArray(input.questions) ? (input.questions as Record<string, unknown>[]) : [];
  return given.map((q, i) => ({
    id: String(i + 1),
    question: str(q.question),
    options: (Array.isArray(q.options) ? (q.options as Record<string, unknown>[]) : []).map((o) => ({ label: str(o.label), note: str(o.description) || null })).filter((o) => o.label !== ""),
    multiple: q.multiSelect === true,
  }));
}

/** The answer as one text per question. Own words stand for every question without a pick; else they follow the last one. */
export function answersInWords(questions: readonly Question[], answers: Record<string, string[]>, text: string | undefined): string[] {
  const own = text?.trim() ?? "";
  const picked = questions.map((q) => (answers[q.id] ?? []).join(", "));
  if (own === "") return picked.map((p) => p || "No answer. Decide yourself.");
  if (picked.includes("")) return picked.map((p) => p || own);
  return picked.map((p, i) => (i === picked.length - 1 ? `${p} (${own})` : p));
}

/** The call as Claude Code wants it back. */
export function answeredInput(tool: string, input: Record<string, unknown>, questions: readonly Question[], answers: Record<string, string[]>, text: string | undefined): Record<string, unknown> {
  const words = answersInWords(questions, answers, text);
  if (tool === ASK_USER) return withAnswer(input, words[0] ?? "");
  if (tool === DIRECT) return withDirectAnswer(input, words[0] ?? "");
  return { questions: input.questions, answers: Object.fromEntries(questions.map((q, i) => [q.question, words[i]!])) };
}
