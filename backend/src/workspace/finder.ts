// Runs in a thread of its own: a pattern can take for ever, and then the thread is simply ended.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import type { TextMatch, TextQuery, TextSearchFile } from "../../../shared/work.ts";
import { MAX_TEXT, plainLines, readText, versionOf } from "./textFile.ts";

export const MAX_MATCHES = 5000;
const [BEFORE, AFTER] = [60, 200];

export interface FinderJob {
  root: string;
  paths: string[];
  query: TextQuery;
  /** Text of the editor that is not saved: this is searched and not the file. */
  unsaved: Record<string, string>;
  /** Null = only look. Else what comes instead, and in which files; `skip` = the matches to leave, by their number. */
  replace: { text: string; files: Record<string, { version: string; skip: number[] }> } | null;
}
export type FinderResult =
  | { kind: "wrong"; why: string }
  | { kind: "found"; files: TextSearchFile[]; count: number; more: boolean; big: number }
  | { kind: "replaced"; files: { path: string; version: string; before: string; after: string; count: number }[]; changed: string[] };

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, (c) => (c === "-" || c === "/" ? c : `\\${c}`));

/** What to look for. A pattern may also be one that only the older rules of patterns allow. */
export function patternOf({ words, matchCase, wholeWord, isPattern }: TextQuery): RegExp {
  const flags = `gm${matchCase ? "" : "i"}`;
  const body = isPattern ? words : escaped(words);
  const [start, end] = wholeWord ? ["(?<![\\p{L}\\p{N}_])(?:", ")(?![\\p{L}\\p{N}_])"] : ["", ""];
  try {
    return new RegExp(start + body + end, `${flags}u`);
  } catch (err) {
    if (!isPattern) throw err;
    return new RegExp(wholeWord ? `(?<!\\w)(?:${body})(?!\\w)` : body, flags);
  }
}

/** "src, *.ts, docs/**" as one test. A name alone counts in every folder, and a folder means all in it. */
export function placesOf(list: string): ((path: string) => boolean) | null {
  const tests = splitList(list).map((one) => {
    const glob = one.replace(/^\.?\/+/, "").replace(/\/+$/, "");
    const body = glob
      .replace(/[\\^$.+()|[\]]/g, "\\$&")
      .replace(/\*\*\/|\*\*|\*|\?|\{|\}|,/g, (s) => ({ "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]", "{": "(?:", "}": ")", ",": "|" })[s]!);
    return new RegExp(`^${glob.includes("/") ? "" : "(?:.*/)?"}(?:${body})(?:/.*)?$`, "i");
  });
  return tests.length === 0 ? null : (path) => tests.some((t) => t.test(path));
}
/** At the commas, but not at those inside { }. */
const splitList = (list: string) => (list.match(/(?:\{[^{}]*\}|[^,{}])+/g) ?? []).map((s) => s.trim()).filter((s) => s !== "" && s !== "/");

/** Finding nothing at a place is no match. */
function* matchesIn(text: string, pattern: RegExp): Generator<RegExpExecArray> {
  pattern.lastIndex = 0;
  for (let m; (m = pattern.exec(text)); ) {
    if (m[0] === "") pattern.lastIndex += text.codePointAt(pattern.lastIndex)! > 0xffff ? 2 : 1;
    else yield m;
    if (pattern.lastIndex > text.length) return;
  }
}

/** $1, $&, $<name>, \n and \t in what comes instead, for patterns only. */
export function fill(template: string, m: RegExpExecArray): string {
  return template.replace(/\$(?:(\$)|(&)|(\d{1,2})|<([^>]+)>)|\\([nt\\])/g, (all, dollar, whole, digits: string | undefined, name: string | undefined, sign: string | undefined) => {
    if (dollar) return "$";
    if (whole) return m[0];
    if (sign) return sign === "n" ? "\n" : sign === "t" ? "\t" : "\\";
    if (name !== undefined) return m.groups ? (m.groups[name] ?? "") : all;
    // "$12" with nine groups is the first one and a 2.
    const n = Number(digits);
    if (n > 0 && n < m.length) return m[n] ?? "";
    const first = Number(digits![0]);
    return digits!.length === 2 && first > 0 && first < m.length ? (m[first] ?? "") + digits![1] : all;
  });
}

function read(root: string, path: string): { text: string; version: string } | "big" | null {
  const full = join(root, path);
  try {
    // What a link leads to is found at its own place, if it is in here at all.
    const stat = lstatSync(full);
    if (!stat.isFile()) return null;
    if (stat.size > MAX_TEXT) return "big";
    const bytes = readFileSync(full);
    const found = readText(bytes);
    return found && { text: plainLines(found.text), version: versionOf(bytes) };
  } catch {
    return null;
  }
}

export function find({ root, paths, query, unsaved, replace }: FinderJob): FinderResult {
  let pattern: RegExp;
  let [only, not]: (((path: string) => boolean) | null)[] = [null, null];
  try {
    pattern = patternOf(query);
    [only, not] = [placesOf(query.only), placesOf(query.not)];
  } catch (err) {
    return { kind: "wrong", why: String(err) };
  }
  if (replace) {
    const files: Extract<FinderResult, { kind: "replaced" }>["files"] = [];
    const changed: string[] = [];
    for (const [path, { version, skip }] of Object.entries(replace.files)) {
      const file = read(root, path);
      if (file === null || file === "big" || file.version !== version) {
        changed.push(path);
        continue;
      }
      const leave = new Set(skip);
      let [after, at, n, count] = ["", 0, 0, 0];
      for (const m of matchesIn(file.text, pattern)) {
        if (leave.has(n++)) continue;
        after += file.text.slice(at, m.index) + (query.isPattern ? fill(replace.text, m) : replace.text);
        at = m.index + m[0].length;
        count += 1;
      }
      if (count > 0) files.push({ path, version, before: file.text, after: after + file.text.slice(at), count });
    }
    return { kind: "replaced", files, changed };
  }
  const files: TextSearchFile[] = [];
  let [count, big, more] = [0, 0, false];
  for (const path of paths) {
    if ((only && !only(path)) || not?.(path)) continue;
    const own = Object.hasOwn(unsaved, path) ? { text: unsaved[path]!, version: null } : read(root, path);
    if (own === null) continue;
    if (own === "big") {
      big += 1;
      continue;
    }
    const matches: TextMatch[] = [];
    let [line, lineAt] = [1, 0];
    let inFile = 0;
    for (const m of matchesIn(own.text, pattern)) {
      if (++inFile > MAX_MATCHES) {
        more = true;
        break;
      }
      for (let next; (next = own.text.indexOf("\n", lineAt)) !== -1 && next < m.index; lineAt = next + 1) line += 1;
      const lineEnd = own.text.indexOf("\n", lineAt) === -1 ? own.text.length : own.text.indexOf("\n", lineAt);
      const from = Math.max(lineAt, m.index - BEFORE);
      const lead = own.text.slice(from, m.index).trimStart();
      const cut = from > lineAt ? "…" : "";
      const shown = own.text.slice(m.index, Math.min(lineEnd, m.index + m[0].length, m.index + AFTER));
      matches.push({ line, column: m.index - lineAt + 1, length: m[0].length, before: cut + lead, match: shown, after: own.text.slice(m.index + shown.length, Math.min(lineEnd, m.index + shown.length + AFTER)) });
    }
    if (matches.length === 0) continue;
    count += matches.length;
    files.push({ path, version: own.version, matches });
    if (count >= MAX_MATCHES) {
      more = true;
      break;
    }
  }
  return { kind: "found", files, count, more, big };
}

if (!isMainThread && parentPort) parentPort.postMessage(find(workerData as FinderJob));
