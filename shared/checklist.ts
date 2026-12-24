// The checklist of a chat: made by Claude, changed by both. Types for both sides.

export type PointState = "todo" | "doing" | "done" | "out";
export interface PointNote {
  id: string;
  by: "you" | "claude";
  text: string;
  at: string;
}
export interface ChecklistPoint {
  id: string;
  text: string;
  state: PointState;
  by: "you" | "claude" | "plan";
  /** Lines of code changed while Claude worked on it. */
  lines: number;
  notes: PointNote[];
  /** What the user changed on it: `new` = Claude has not seen that yet, `seen` = it has, and the point is still open. */
  mark: "new" | "seen" | null;
  /** From a list that was finished before this one. */
  old: boolean;
}
export interface ChecklistView {
  points: ChecklistPoint[];
  done: number;
  total: number;
  /** The user changed something that Claude has to do something about, and it has not seen it yet. */
  work: boolean;
}
export type ChecklistCounts = Record<string, { done: number; total: number }>;

export type ChecklistChange =
  /** `key` = made by the page, so a second try adds nothing twice. */
  | { do: "add"; key: string; text: string }
  /** `was` = what stood there when the user began to write. */
  | { do: "reword"; id: string; text: string; was: string }
  | { do: "state"; id: string; state: "todo" | "done" | "out" }
  /** `before` null = to the end. */
  | { do: "move"; id: string; before: string | null }
  | { do: "comment"; id: string; key: string; text: string }
  | { do: "delete"; id: string };

export interface ChecklistMethods {
  "checklist.get": { params: { threadId: string }; result: ChecklistView };
  /** Only chats where something is still open. */
  "checklist.counts": { params: Record<string, never>; result: { chats: ChecklistCounts } };
  "checklist.change": { params: { threadId: string; change: ChecklistChange }; result: ChecklistView };
  /** Claude goes on with what the user changed, without another message. */
  "checklist.goOn": { params: { threadId: string }; result: Record<string, never> };
}
