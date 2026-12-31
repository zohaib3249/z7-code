import type { Problem, Span, Suggestion, TextChange } from "../../../shared/language.ts";
import { COLOURED } from "../../../shared/language.ts";
import type { LintMessage } from "./linter.ts";
import { type LspDiagnostic, type LspRange, spanOf } from "./lsp.ts";

// What the servers say, in the words of the page.

/** Not every TypeScript says itself which of its hints are about something unused, or old. */
const UNUSED = /^(6133|6138|6192|6196|6198|6199|6205)$/;
const OLD = /^(6385|6386|6387)$/;

export function problemOf(path: string, d: LspDiagnostic, from: string): Problem {
  const tag = d.tags?.includes(1) || UNUSED.test(String(d.code)) ? ("unused" as const) : d.tags?.includes(2) || OLD.test(String(d.code)) ? ("old" as const) : undefined;
  const code = d.code === undefined ? null : typeof d.code === "number" || /^\d+$/.test(d.code) ? `TS${d.code}` : d.code;
  return { path, at: spanOf(d.range), level: tag !== undefined && d.severity !== 1 ? "hint" : d.severity === 1 || d.severity === undefined ? "error" : d.severity === 2 ? "warning" : "hint", from, rule: code, link: d.codeDescription?.href ?? null, text: typeof d.message === "string" ? d.message : d.message.value, fixable: false, ...(tag ? { faded: tag } : {}) };
}

export function lintProblem(path: string, m: LintMessage, links: Record<string, string>): Problem {
  const line = Math.max(1, m.line ?? 1);
  const column = Math.max(1, m.column ?? 1);
  return { path, at: [line, column, m.endLine ?? line, m.endColumn ?? column + 1], level: m.severity === 2 ? "error" : "warning", from: "ESLint", rule: m.ruleId, link: m.ruleId === null ? null : (links[m.ruleId] ?? null), text: m.message, fixable: Boolean(m.fix || m.suggestions?.length), ...(m.ruleId?.endsWith("no-unused-vars") ? { faded: "unused" as const } : {}) };
}

/** From a place in the text to line and column. */
export function spanAt(text: string, from: number, to: number): Span {
  const spot = (at: number): [number, number] => {
    const before = text.slice(0, at);
    return [before.split("\n").length, at - before.lastIndexOf("\n")];
  };
  return [...spot(from), ...spot(to)];
}

/** What changed, as one piece as small as it can be in whole lines, so that the cursor stays where it is. */
export function between(old: string, now: string): TextChange[] {
  if (old === now) return [];
  const a = old.split("\n");
  const b = now.split("\n");
  let start = 0;
  while (start < a.length - 1 && start < b.length - 1 && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - 1 - start && end < b.length - 1 - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const last = a.length - end;
  return [{ at: [start + 1, 1, last, a[last - 1]!.length + 1], text: b.slice(start, b.length - end).join("\n") }];
}

export interface LspItem {
  label: string;
  labelDetails?: { detail?: string; description?: string };
  kind?: number;
  detail?: string;
  sortText?: string;
  filterText?: string;
  insertText?: string;
  insertTextFormat?: number;
  textEdit?: { newText: string; range?: LspRange; insert?: LspRange };
  textEditText?: string;
  deprecated?: boolean;
  tags?: number[];
  data?: unknown;
  additionalTextEdits?: { range: LspRange; newText: string }[];
  documentation?: string | { value: string };
}
export interface LspItems {
  isIncomplete?: boolean;
  items: LspItem[];
  itemDefaults?: { editRange?: LspRange | { insert: LspRange }; insertTextFormat?: number; data?: unknown };
}

/** In this order all letters of `typed` are in it. */
export function fits(word: string, typed: string): boolean {
  let i = 0;
  for (const ch of word) if (ch === typed[i]) i++;
  return i === typed.length;
}

export function suggestionOf(item: LspItem, id: string, defaults: LspItems["itemDefaults"]): Suggestion {
  const range = item.textEdit?.range ?? item.textEdit?.insert ?? (defaults?.editRange && ("start" in defaults.editRange ? defaults.editRange : defaults.editRange.insert));
  return {
    id,
    label: item.label,
    more: [item.labelDetails?.detail, item.labelDetails?.description].filter(Boolean).join(" ") || (item.detail ?? "").split("\n")[0]!,
    kind: item.kind ?? 1,
    insert: item.textEdit?.newText ?? item.textEditText ?? item.insertText ?? item.label,
    snippet: (item.insertTextFormat ?? defaults?.insertTextFormat) === 2,
    at: range ? spanOf(range) : null,
    sort: item.sortText ?? item.label,
    filter: item.filterText ?? item.label,
    old: item.deprecated === true || item.tags?.includes(1) === true,
  };
}

/** The colours by our own list of kinds; what has no colour of its own is left out. */
export function coloursOf(data: readonly number[], legend: { tokenTypes: readonly string[]; tokenModifiers: readonly string[] }): number[] {
  const own = legend.tokenTypes.map((t) => (COLOURED as readonly string[]).indexOf(t === "struct" ? "class" : t === "member" ? "method" : t));
  const fixed = 1 << legend.tokenModifiers.indexOf("readonly");
  const out: number[] = [];
  let line = 0;
  let column = 0;
  let lastLine = 0;
  let lastColumn = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    line += data[i]!;
    column = data[i] === 0 ? column + data[i + 1]! : data[i + 1]!;
    let kind = own[data[i + 3]!] ?? -1;
    if (kind < 0) continue;
    if (fixed > 0 && (data[i + 4]! & fixed) !== 0 && COLOURED[kind] === "variable") kind = COLOURED.indexOf("constant");
    out.push(line - lastLine, line === lastLine ? column - lastColumn : column, data[i + 2]!, kind, 0);
    lastLine = line;
    lastColumn = column;
  }
  return out;
}

export function wordsOf(doc: unknown): string {
  if (doc === null || doc === undefined) return "";
  if (typeof doc === "string") return doc;
  if (Array.isArray(doc)) return doc.map(wordsOf).filter(Boolean).join("\n\n");
  const d = doc as { value?: string; language?: string };
  return d.language ? `\`\`\`${d.language}\n${d.value ?? ""}\n\`\`\`` : (d.value ?? "");
}

/** The first line of what a tool said, which is the one that tells. */
export function plainWhy(err: unknown): string {
  const said = String((err as Error)?.message ?? err).split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "";
  return said === "" ? "It stopped without saying why." : `It said: ${said.slice(0, 300)}`;
}
