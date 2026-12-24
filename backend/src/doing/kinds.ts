import type { DoFact } from "../../../shared/doing.ts";
import type { MethodName, MethodParams, MethodResult } from "../../../shared/protocol.ts";
import { OwnToolError } from "../tools/ownServer.ts";

export type Given = Record<string, unknown>;
export type Json = Record<string, unknown>;

/** Said to Claude: what it asked for can't be proposed. */
export const wrong = (text: string) => new OwnToolError(text);
/** Said to the user on the card: this step was not done, so nothing after it is. */
export class Stopped extends Error {}

export interface Ctx {
  threadId: string;
  /** Null = a chat without a repo. */
  projectId: string | null;
  /** What a repo on this computer is called in the left bar. */
  repoName(projectId: string): string;
  /** The app's method, only one of those that look. */
  read<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>>;
}
/** Once the user said yes. */
export interface RunCtx extends Ctx {
  /** The same method as the button on the page, only one the entry names. */
  call<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>>;
  /** The same for each try of this step. */
  commandId: string;
  /** Shown on the card while it goes on. */
  say(words: string): void;
  /** Throws once the user presses Stop. */
  wait(ms: number): Promise<void>;
}

/** One step, looked up when Claude asked for it. Everything in it is what will run. */
export interface Ready {
  words: string;
  yes: string;
  facts: DoFact[];
  careful?: string[];
  /** What it runs with, and how things stood when the card was made. */
  with: Json;
}
export interface Before {
  name: string;
  /** What Claude gave, to look the same up once more after the yes. */
  given: Given;
  with: Json;
}
export interface Done extends Before {
  out: Json;
}
export interface Came {
  said: string;
  href?: string;
  /** For the steps after it. */
  out?: Json;
}

interface Entry {
  name: string;
  group: string;
  /** In the user's words. */
  about: string;
  /** What Claude gives, each with what to put in; "?" at the end of a name = may be left out. */
  takes: Record<string, string>;
}
export interface Look extends Entry {
  kind: "look";
  method: MethodName;
  look(given: Given, ctx: Ctx): Promise<unknown>;
}
/** `now` = small, only in the app, and taken back with one click: runs at once, with a line in the chat. */
export interface Do extends Entry {
  kind: "now" | "ask";
  methods: readonly MethodName[];
  prepare(given: Given, ctx: Ctx, before: readonly Before[]): Promise<Ready>;
  /** Before the first step runs: is all of it still as on the card? `before` as in `prepare`. Left out = the card is made once more and has to be the same. */
  check?(step: Ready, ctx: Ctx, before: readonly Before[]): Promise<void>;
  run(step: Ready, ctx: RunCtx, done: readonly Done[]): Promise<Came>;
}

/** The card made anew after the yes, against the one the user saw. */
export function sameAsShown(shown: Ready, now: Ready): void {
  const flat = (x: unknown) => JSON.stringify(x);
  const old = new Map(shown.facts.map((f) => [f.label, flat(f)]));
  const other = [...new Set([...now.facts.filter((f) => old.get(f.label) !== flat(f)), ...shown.facts.filter((f) => !now.facts.some((g) => g.label === f.label))].map((f) => f.label))];
  if (other.length > 0) throw new Stopped(`${other.map((l) => `“${l}”`).join(", ")} changed since this was shown. Ask Claude for a new card.`);
  if (shown.words !== now.words || flat(shown.careful ?? []) !== flat(now.careful ?? []) || flat(shown.with) !== flat(now.with)) throw new Stopped(CHANGED);
}
export const CHANGED = "What this is about changed since this was shown. Ask Claude for a new card.";

export const fact = (label: string, text: string): DoFact => ({ label, text });
export const exact = (label: string, text: string): DoFact => ({ label, text, exact: true });
export const listed = (label: string, list: string[]): DoFact => ({ label, text: "", list });
export const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : more}`;

/** What Claude gave, read strictly: a wrong word is said back to it, never guessed. */
export function str(given: Given, name: string, max = 60_000): string {
  const v = given[name];
  if (typeof v !== "string" || v.trim() === "") throw wrong(`Give \`${name}\` as text.`);
  if (v.length > max) throw wrong(`\`${name}\` is too long: at most ${max} letters.`);
  return v.trim();
}
export const maybe = (given: Given, name: string, max?: number): string | null => (given[name] === undefined || given[name] === null || given[name] === "" ? null : str(given, name, max));
export function yes(given: Given, name: string, usual = false): boolean {
  const v = given[name];
  if (v === undefined || v === null) return usual;
  if (typeof v !== "boolean") throw wrong(`\`${name}\` is true or false.`);
  return v;
}
export function num(given: Given, name: string): number | null {
  const v = given[name];
  if (v === undefined || v === null) return null;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw wrong(`\`${name}\` is a whole number.`);
  return n;
}
export function words(given: Given, name: string): string[] {
  const v = given[name];
  const all = typeof v === "string" ? [v] : v;
  if (all === undefined || all === null) return [];
  if (!Array.isArray(all) || all.some((x) => typeof x !== "string" || x === "")) throw wrong(`\`${name}\` is a list of texts.`);
  return all as string[];
}
/** The one that is meant by its id, or by a name only one has. */
export function theOne<T>(all: readonly T[], said: string, what: string, names: (x: T) => readonly (string | null)[]): T {
  const low = said.toLowerCase();
  const hits = all.filter((x) => names(x).some((n) => n?.toLowerCase() === low));
  if (hits.length === 1) return hits[0]!;
  const list = all.slice(0, 40).map((x) => `- ${names(x).filter(Boolean).join(" | ")}`).join("\n");
  throw wrong(`${hits.length === 0 ? `There is no ${what} "${said}".` : `More than one ${what} is called "${said}".`} ${all.length === 0 ? "There are none." : `Name one of these exactly:\n${list}`}`);
}
