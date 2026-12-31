/** Line, column, last line, last column; all from 1, as the editor counts. */
export type Span = [line: number, column: number, endLine: number, endColumn: number];

/** Something a checker of the project found. */
export interface Problem {
  path: string;
  at: Span;
  level: "error" | "warning" | "hint";
  /** Who says it: "TypeScript", "ESLint". */
  from: string;
  /** Its name there, to look it up or switch it off. */
  rule: string | null;
  link: string | null;
  text: string;
  /** The checker can put it right by itself. */
  fixable: boolean;
  /** Shown faded: nobody uses it, or it should not be used any more. */
  faded?: "unused" | "old";
}

export interface TextChange {
  at: Span;
  text: string;
}
export type FileChanges = { path: string; changes: TextChange[] }[];

/** What helps with the open file. */
export interface FileHelp {
  /** The programs behind it, with their version. Empty = the editor is on its own. */
  by: string[];
  /** It knows the whole project: names, imports, types. */
  knows: boolean;
  /** The code rules of the project are looked at too. */
  rules: boolean;
  /** Something is missing for more, in plain words. */
  missing: string | null;
  /** From .editorconfig. */
  indent: { spaces: boolean; size: number } | null;
  /** Who tidies the format; null = the editor itself. */
  formatter: string | null;
}

export interface Suggestion {
  /** For `language.more`. */
  id: string;
  label: string;
  /** Quiet, behind it: what it takes, where it comes from. */
  more: string;
  /** As in the Language Server Protocol. */
  kind: number;
  insert: string;
  /** `insert` has places to fill in. */
  snippet: boolean;
  /** What it takes the place of; null = the word before the cursor. */
  at: Span | null;
  sort: string;
  filter: string;
  old: boolean;
}
export interface Fix {
  /** For `language.fix`. */
  id: string;
  title: string;
  kind: "quickfix" | "refactor" | "source";
  preferred: boolean;
}
export interface CodeSpot {
  /** Null = it lies outside of the chat's folder. */
  path: string | null;
  at: Span;
}
export interface CallHelp {
  /** Which one is meant, and which of its parts is written now. */
  active: number;
  part: number;
  ways: { label: string; doc: string; parts: { label: string | [number, number]; doc: string }[] }[];
}

/** One checker in one folder of the project. */
export interface CheckerState {
  name: string;
  folder: string;
  state: "ok" | "failed";
  /** When it failed: why, in plain words, with the first lines it said. */
  why: string | null;
}
export interface ProjectProblems {
  state: "never" | "running" | "done";
  at: string | null;
  /** Files changed since then. */
  old: boolean;
  problems: Problem[];
  /** So many more were found. */
  more: number;
  checkers: CheckerState[];
}

interface InFile {
  threadId: string;
  path: string;
}
export interface LanguageMethods {
  /** The text as it is in the editor now; the first one opens the file for the helpers. */
  "language.text": { params: InFile & { text: string }; result: FileHelp };
  "language.close": { params: InFile; result: Record<string, never> };
  /** `names` = what doesn't fit together, `rules` = the code rules of the project. `failed` = why there is no answer, in plain words. */
  "language.problems": { params: InFile & { of: "names" | "rules" }; result: { problems: Problem[]; failed: string | null } };
  "language.suggest": { params: InFile & { line: number; column: number; sign: string | null }; result: { list: Suggestion[]; all: boolean } };
  "language.more": { params: { id: string }; result: { more: string; doc: string; changes: TextChange[] } };
  "language.hover": { params: InFile & { line: number; column: number }; result: { text: string; at: Span | null } };
  "language.places": { params: InFile & { line: number; column: number; what: "definition" | "references" | "implementation" | "typeDefinition" }; result: { places: CodeSpot[] } };
  "language.rename": { params: InFile & { line: number; column: number; name: string }; result: { files: FileChanges } };
  "language.call": { params: InFile & { line: number; column: number }; result: { help: CallHelp | null } };
  "language.colours": { params: InFile; result: { data: number[] } };
  "language.fixes": { params: InFile & { at: Span }; result: { fixes: Fix[] } };
  "language.fix": { params: { id: string }; result: { files: FileChanges } };
  /** For the whole file. `imports` = sort them and take the unused away; `missing` = add those that are not there; `all` = everything the checkers can put right. */
  "language.tidy": { params: InFile & { what: "format" | "imports" | "missing" | "all" }; result: { files: FileChanges } };
  "problems.list": { params: { threadId: string }; result: ProjectProblems };
  "problems.check": { params: { threadId: string }; result: Record<string, never> };
}

/** The kinds of names that get a colour of their own, by their number in `language.colours`. */
export const COLOURED = ["namespace", "class", "enum", "interface", "type", "typeParameter", "parameter", "variable", "property", "enumMember", "function", "method", "decorator", "constant"] as const;
