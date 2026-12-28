// How much a chat has in view (its context), what it is made of, and making it shorter. For both sides; only types and plain functions.

/** What the user sends, or presses, to make a chat shorter. */
export const SHORTEN = "/compact";
export const isShorten = (text: string): boolean => text.trim() === SHORTEN;

export interface ContextPart {
  name: string;
  tokens: number;
}
/** What a program says about it. Null = it doesn't. */
export interface ContextSaid {
  used: number | null;
  size: number | null;
  /** It makes the chat shorter by itself at so many tokens. */
  shortensAt: number | null;
  /** Of what the program or the app knows: its prompt, tools, rules, skills. */
  parts: ContextPart[];
  /** The parts are all there is: the talk itself is in them. */
  whole: boolean;
}
export interface ContextView {
  used: number;
  size: number | null;
  shortensAt: number | null;
  /** The biggest first. */
  parts: ContextPart[];
  /** `said` = the program gave the number. Else the app counted what is in the chat. */
  said: boolean;
  /** When it was read. */
  at: string;
}

/** One thing the model has in view. */
export interface RawEntry {
  id: string;
  role: "system" | "user" | "assistant" | "tool";
  /** "System prompt", "Calls Bash", "You". */
  what: string;
  /** Only its beginning when `letters` is more. */
  text: string;
  letters: number;
  at: string | null;
  bad?: boolean;
}
export interface RawContext {
  /** What the model has in view now, oldest first. */
  entries: RawEntry[];
  /** What was said or sent earlier and is no longer in view: made shorter, taken back, or changed since. Oldest first. */
  past: RawEntry[];
  /** `sent` = what the program wrote down as sent. `app` = what the app knows of the chat: this program shows no more. */
  from: "sent" | "app";
}

export interface ContextMethods {
  "thread.raw": { params: { threadId: string }; result: RawContext };
  /** All of one entry. */
  "thread.rawText": { params: { threadId: string; id: string }; result: { text: string } };
  /** Null = there is nothing in view yet. */
  "thread.context": { params: { threadId: string }; result: { context: ContextView | null } };
}

/** A token is about four letters. */
export const guessTokens = (letters: number): number => Math.round(letters / 4);

/** "grok-4.7[context=256k,fast=true]" → 256000. Null = the name doesn't say. */
export function windowIn(model: string): number | null {
  const [, n, unit] = /[[,]context=(\d+(?:\.\d+)?)([km])?/i.exec(model) ?? [];
  return n === undefined ? null : Number(n) * (unit === undefined ? 1 : unit.toLowerCase() === "m" ? 1_000_000 : 1_000);
}
