/** Where a fact holds: in every repo, in one repo, or only in one chat. */
export type MemoryLevel = "app" | "repo" | "chat";
/** What agents get first. "always" = told to every chat; "important" = told as long as there is room; "needed" = found when a message or a task is about it. */
export const PRIORITIES = ["always", "important", "needed"] as const;
export type MemoryPriority = (typeof PRIORITIES)[number];
export const PRIORITY_WORDS: Record<MemoryPriority, string> = { always: "Always", important: "Important", needed: "When needed" };

export interface MemoryFact {
  id: number;
  level: MemoryLevel;
  /** The repo or the chat it holds for. Null = every repo. */
  owner: string | null;
  /** What it is about, in a few words. There is one fact for each. */
  topic: string;
  text: string;
  priority: MemoryPriority;
  by: "user" | "agent";
  /** Files of the repo it was read from, and those of them that are different now. */
  files: string[];
  changed: string[];
  /** The chat it was saved in, while that is still there. */
  from: { threadId: string; title: string } | null;
  at: string;
  /** What it said before, the newest first. */
  before: { text: string; by: "user" | "agent"; at: string }[];
}

export interface MemoryMethods {
  /** How many there are, for every repo of the list. */
  "memory.places": { params: Record<string, never>; result: { /** With those of single chats. */ all: number; app: number; repos: { projectId: string; title: string; count: number }[] } };
  "memory.list": { params: { level: "app" | "repo"; owner: string | null }; result: { facts: MemoryFact[] } };
  /**
   * All of it, or of one place (`at` = "app" for every repo, else a repo): place by place, the most important first. Only the first `most`
   * with every word of `search`; `more` = how many come after them, `kept` = how many there are without the search. `chats` = whose own facts are among them, the newest first.
   */
  "memory.all": { params: { at: string | null; search: string; most: number }; result: { at: string | null; facts: MemoryFact[]; more: number; kept: number; chats: { threadId: string; title: string }[] } };
  /** Beside a chat: its own, and what it saved for later ones. */
  "memory.ofChat": { params: { threadId: string }; result: { chat: MemoryFact[]; saved: MemoryFact[]; repo: { projectId: string; title: string; count: number } | null; app: number } };
  /** By the user. `id` null = a new one. */
  "memory.save": { params: { id: number | null; level: MemoryLevel; owner: string | null; topic: string; text: string; priority: MemoryPriority }; result: { id: number } };
  "memory.remove": { params: { id: number }; result: Record<string, never> };
  /** Takes a removal back. */
  "memory.back": { params: { id: number }; result: Record<string, never> };
}
