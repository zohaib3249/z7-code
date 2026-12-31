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
  /** Around the first word that was looked for, when it stands further down in the text. */
  found?: string;
}
export type RawShows = "all" | RawEntry["role"];
/** What of it is wanted. Words are looked for in all of each text, big and small letters alike. */
export interface RawAsk {
  shows: RawShows;
  words: string;
}
/** An agent that another one started. */
export interface RawHelper {
  id: string;
  name: string;
  at: string;
}
/** One stretch of the raw context, the newest page of it. All numbers count only what was asked for. */
export interface RawPart {
  /** The instructions and tools at its beginning: always all of them. */
  head: RawEntry[];
  /** The newest of the talk, oldest first. */
  entries: RawEntry[];
  /** So many older ones of the talk are left. */
  left: number;
  parts: number;
  letters: number;
  /** The first of the talk: something else = the older pages are no longer true either. */
  first: string | null;
  /** When it began and ended. */
  from: string | null;
  to: string | null;
}
export interface RawContext {
  /** What the model has in view now, oldest first. */
  now: RawPart;
  /** What was said or sent earlier and is no longer in view: made shorter, taken back, or changed since. Oldest first. */
  past: RawPart;
  /** Each has a context of its own; it is read when it is opened. In the order they began. All of them, whatever is asked for. */
  helpers: RawHelper[];
  /** `sent` = what the program wrote down as sent. `app` = what the app knows of the chat: this program shows no more. */
  from: "sent" | "app";
  /** Nothing was said yet. */
  empty: boolean;
  /** What this is the answer to. */
  asked: RawAsk;
}
/** `hits` = so many of its parts are what is asked for. 0 = only its name is. */
export type RawFound = RawHelper & { hits: number };

export interface ContextMethods {
  "thread.raw": { params: { threadId: string } & Partial<RawAsk>; result: RawContext };
  /** The next page before `at`, or after it. Null = from the end, or from the start. `of` is a part of the chat, or a helper by its id. */
  "thread.rawMore": { params: { threadId: string; of: "now" | "past" | { helper: string }; to: "older" | "newer"; at: string | null } & Partial<RawAsk>; result: { entries: RawEntry[]; left: number } };
  /** All that one helper had in view, from start to end. */
  "thread.rawHelper": { params: { threadId: string; helper: string } & Partial<RawAsk>; result: { part: RawPart; asked: RawAsk } };
  /** The helpers that have what is asked for: all they had in view is read. */
  "thread.rawFind": { params: { threadId: string } & Partial<RawAsk>; result: { helpers: RawFound[]; asked: RawAsk } };
  /** All of one entry; `helper` = it is one of its. */
  "thread.rawText": { params: { threadId: string; id: string; helper?: string }; result: { text: string } };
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
