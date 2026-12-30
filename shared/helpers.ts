// The agents a chat's own agent starts, for "Agents" beside the chat. Types for both sides.

import type { Item, RunSource, Thread } from "../backend/src/chats/types.ts";

/** One of them, in the list. */
export interface HelperLine {
  id: string;
  /** The agent that started it. Null: the chat's own. */
  parentId: string | null;
  /** The message it was started for, one of `asks`. */
  askId: string;
  /** What kind of agent it is, like "coder". */
  name: string;
  /** "Coder", or "Coder 2" when the chat had more of them. */
  title: string;
  task: string;
  /** Which model does it, as a chat keeps it. Null: not known. */
  model: string | null;
  /** It was done before, and the main agent woke it for this. */
  woken: boolean;
  /** Then: the time before, one of this list too. */
  before: string | null;
  /** It was not taken up again: Claude Code or a limit said no. */
  refused?: true;
  /** What it asked the main agent, and what that one wrote then. Null: no answer yet; `waits` = it does nothing until there is one. */
  asked: { question: string; answer: string | null; waits: boolean }[];
  /** What the main agent wrote to it while it worked, answers left out. `read` = it has it. */
  told: { text: string; read: boolean }[];
  state: "working" | "needs" | "done" | "failed" | "stopped";
  /** It works, and does nothing until one it started is done. */
  waits?: true;
  startedAt: string;
  /** Null: it still works, or it is not known. */
  endedAt: string | null;
  /** Counted when the whole answer is done. */
  tokens: number | null;
  dollars: number | null;
  /** Files it changed, from the top of the repo. */
  files: string[];
}
/** Another folder the agents of this chat work in. */
export interface PartLine extends Pick<Thread, "runState" | "badge" | "waitsFor" | "branch" | "projectId" | "worktreeState"> {
  threadId: string;
  /** From before: it has an agent of its own there, with a talk of its own. */
  agent: boolean;
  /** Why its folder could not be made. */
  problem: string | null;
  repo: string;
  title: string;
  /** Which side is merged first, and why. Null = nobody said, and it is not written down. */
  order: { first: "part" | "main"; why: string } | null;
  /** Each time that agent got something to do. */
  given: { askId: string; at: string }[];
  /** Those the agent there started. */
  helpers: HelperLine[];
}
/** A message, and how the chat's own agent stands with it. What it goes on with by itself counts to the message before. */
export interface AskLine extends Pick<HelperLine, "state" | "startedAt" | "endedAt"> {
  id: string;
  source: RunSource;
  text: string;
  /** Which model answered last. */
  model: string | null;
}
export interface HelperNote {
  id: string;
  /** Which time of the agent it was written in. */
  helperId: string;
  text: string;
  /** `read` = the agent has it. `passed on` = the agent was done, so the main agent got it. */
  state: "waits" | "read" | "passed on";
  at: string;
}
/** What is not in the chat's own items. */
export interface HelperView extends HelperLine {
  rules: number;
  /** The plan was there when it was started. */
  hadPlan: boolean;
  /** Its own guardrails, on top of those of the chat. */
  never: string[];
  ask: string[];
  /** Of all its times. */
  notes: HelperNote[];
  stopping: boolean;
}

export interface HelperMethods {
  "helpers.list": { params: { threadId: string }; result: { asks: AskLine[]; helpers: HelperLine[]; parts: PartLine[] } };
  "helpers.get": { params: { threadId: string; helperId: string }; result: HelperView };
  /** Itself and all it did, each time it was resumed too, when it is further back than what the page has of the chat. */
  "helpers.items": { params: { threadId: string; helperId: string }; result: { items: Item[] } };
  /** Twice is once. */
  "helpers.tell": { params: { threadId: string; helperId: string; text: string; commandId: string }; result: Record<string, never> };
  "helpers.stop": { params: { threadId: string; helperId: string }; result: Record<string, never> };
}
