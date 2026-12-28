import type { TextMatch, TextSearch, TextSearchFile } from "../../../shared/protocol.ts";

/** A place in the results: a file, or a match by its number in it. */
export const placeOf = (path: string, n?: number) => (n === undefined ? path : `${path}\n${n}`);

export type FoundLine = { kind: "file"; key: string; file: TextSearchFile; count: number; open: boolean } | { kind: "match"; key: string; file: TextSearchFile; n: number; match: TextMatch };

/** The results as lines, without what the user took out of them. */
export function foundLines(found: TextSearch, folded: ReadonlySet<string>, left: ReadonlySet<string>): FoundLine[] {
  const lines: FoundLine[] = [];
  for (const file of found.files) {
    if (left.has(file.path)) continue;
    const matches = file.matches.map((match, n) => ({ match, n })).filter(({ n }) => !left.has(placeOf(file.path, n)));
    if (matches.length === 0) continue;
    const open = !folded.has(file.path);
    lines.push({ kind: "file", key: file.path, file, count: matches.length, open });
    if (open) for (const { match, n } of matches) lines.push({ kind: "match", key: placeOf(file.path, n), file, n, match });
  }
  return lines;
}

/** What to replace: everything still in the list, or only what is in `only`. */
export function toReplace(found: TextSearch, left: ReadonlySet<string>, only: string | null): { path: string; version: string; skip: number[] }[] {
  const [onlyPath, onlyN] = only?.split("\n") ?? [];
  return found.files.flatMap((f) => {
    if (f.version === null || left.has(f.path) || (onlyPath !== undefined && f.path !== onlyPath)) return [];
    const skip = f.matches.flatMap((_, n) => (left.has(placeOf(f.path, n)) || (onlyN !== undefined && n !== Number(onlyN)) ? [n] : []));
    return skip.length === f.matches.length ? [] : [{ path: f.path, version: f.version, skip }];
  });
}

/** A line in pieces: those that are one of the words, and what stands between them. */
export function marked(text: string, query: string): { text: string; hit: boolean }[] {
  const words = query.trim().split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (words.length === 0) return [{ text, hit: false }];
  // With the words as a group, every second piece is one of them.
  return text.split(new RegExp(`(${words.join("|")})`, "gi")).map((t, i) => ({ text: t, hit: i % 2 === 1 })).filter((p) => p.text !== "");
}
