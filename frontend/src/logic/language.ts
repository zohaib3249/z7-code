import type { Problem, TextChange } from "../../../shared/language.ts";

/** The text with these changes made. They say where by the text as it was, all of them. */
export function applied(text: string, changes: readonly TextChange[]): string {
  const starts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  const place = (line: number, column: number) => (line > starts.length ? text.length : Math.min(starts[line - 1]! + column - 1, (starts[line] ?? text.length + 1) - 1));
  const parts = changes.map((c, i) => ({ from: place(c.at[0], c.at[1]), to: place(c.at[2], c.at[3]), text: c.text, i })).sort((a, b) => a.from - b.from || a.to - b.to || a.i - b.i);
  let out = "";
  let at = 0;
  for (const p of parts) {
    if (p.from < at) continue;
    out += text.slice(at, p.from) + p.text;
    at = p.to;
  }
  return out + text.slice(at);
}

export interface Count {
  errors: number;
  warnings: number;
}
/** What of the project's problems is worth a number: hints are only for the one who is in the file. */
export function countOf(list: readonly { level: Problem["level"] }[]): Count {
  return { errors: list.filter((p) => p.level === "error").length, warnings: list.filter((p) => p.level === "warning").length };
}
export function countText({ errors, warnings }: Count): string {
  const some = (n: number, one: string) => (n === 0 ? null : `${n.toLocaleString("en")} ${n === 1 ? one : `${one}s`}`);
  return [some(errors, "error"), some(warnings, "warning")].filter(Boolean).join(", ") || "no problems";
}

/** By file. Of an open file what is true right now counts, of the others the last check of the whole project. */
export function byFile(checked: readonly Problem[], live: ReadonlyMap<string, readonly Problem[]>): Map<string, Problem[]> {
  const all = new Map<string, Problem[]>();
  const add = (path: string, p: Problem) => void (all.get(path)?.push(p) ?? all.set(path, [p]));
  for (const p of checked) if (p.level !== "hint" && !live.has(p.path)) add(p.path, p);
  for (const [path, list] of live) for (const p of list) if (p.level !== "hint") add(path, p);
  for (const list of all.values()) list.sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]);
  return new Map([...all].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The worst in each file and in every folder on the way to it. */
export function marksOf(files: ReadonlyMap<string, readonly Problem[]>): Map<string, Count> {
  const all = new Map<string, Count>();
  for (const [path, list] of files) {
    const own = countOf(list);
    const parts = path.split("/");
    for (let i = parts.length; i > 0; i--) {
      const at = parts.slice(0, i).join("/");
      const now = all.get(at) ?? { errors: 0, warnings: 0 };
      all.set(at, { errors: now.errors + own.errors, warnings: now.warnings + own.warnings });
    }
  }
  return all;
}
