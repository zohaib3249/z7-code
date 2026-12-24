import type { DbKind } from "../../../shared/database.ts";

/** One piece of a statement. Comments and space are left out. */
export interface Word {
  /** `word` = not in quotes, in lower case. `name` = in quotes, as it is meant. */
  is: "word" | "name" | "text" | "number" | "sign" | "param" | /** A comment MySQL runs, or quotes that hide letters: nobody can tell. */ "hidden";
  text: string;
  at: number;
  end: number;
}

/** How this database reads quotes; it can be set. */
export interface Reads {
  kind: DbKind;
  /** MySQL: `\'` doesn't end a text. */
  backslash?: boolean;
  /** MySQL: "x" is a name, not a text. */
  quotedNames?: boolean;
}

const LETTER = /[\p{L}\p{Nl}_]/u;
const IN_WORD = /[\p{L}\p{N}\p{M}_$]/u;

/** Cuts a text into words. A quote or comment that never ends goes to the end of the text. */
export function* wordsOf(sql: string, reads: Reads, from = 0): Generator<Word> {
  const { kind } = reads;
  const isMy = kind === "mysql";
  const backslash = isMy && (reads.backslash ?? true);
  let i = from;
  /** The end of a quoted piece that starts at `i`; two closing ones are one inside it. */
  const quoted = (close: string, slash: boolean): number => {
    let j = i + 1;
    while (j < sql.length) {
      if (slash && sql[j] === "\\") j += 2;
      else if (sql[j] !== close) j += 1;
      else if (sql[j + 1] === close) j += 2;
      else return j + 1;
    }
    return sql.length;
  };
  const inside = (end: number, close: string) => sql.slice(i + 1, end - 1).replaceAll(close + close, close);
  while (i < sql.length) {
    const c = sql[i]!;
    const next = sql[i + 1];
    if (/\s/.test(c) || c === "﻿") {
      i += 1;
      continue;
    }
    if ((c === "-" && next === "-" && (!isMy || sql[i + 2] === undefined || /[\s\x00-\x1f]/.test(sql[i + 2]!))) || (isMy && c === "#")) {
      const end = kind === "postgres" ? sql.slice(i).search(/[\r\n]/) : sql.slice(i).indexOf("\n");
      i = end === -1 ? sql.length : i + end;
      continue;
    }
    if (c === "/" && next === "*") {
      if (isMy && (sql[i + 2] === "!" || (sql[i + 2] === "M" && sql[i + 3] === "!"))) {
        yield { is: "hidden", text: "/*!", at: i, end: i + 3 };
        i += 3;
        continue;
      }
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth > 0) {
        if (sql[j] === "*" && sql[j + 1] === "/") {
          depth -= 1;
          j += 2;
        } else if ((kind === "postgres" || kind === "sqlserver") && sql[j] === "/" && sql[j + 1] === "*") {
          depth += 1;
          j += 2;
        } else j += 1;
      }
      i = Math.min(j, sql.length);
      continue;
    }
    const at = i;
    const give = (is: Word["is"], end: number, text = sql.slice(at, end)): Word => {
      i = end;
      return { is, text, at, end };
    };
    if (kind === "postgres" && /[uU]/.test(c) && next === "&" && (sql[i + 2] === '"' || sql[i + 2] === "'")) {
      i += 2;
      const end = quoted(sql[i]!, false);
      yield give("hidden", end, "U&");
      continue;
    }
    if (kind === "postgres" && /[eE]/.test(c) && next === "'") {
      i += 1;
      yield give("text", quoted("'", true));
      continue;
    }
    if (/[nNxXbB]/.test(c) && next === "'") {
      i += 1;
      yield give("text", quoted("'", backslash));
      continue;
    }
    if (c === "'") {
      yield give("text", quoted("'", backslash));
      continue;
    }
    if (c === '"') {
      const isText = isMy && !reads.quotedNames;
      const end = quoted('"', isText && backslash);
      yield give(isText ? "text" : "name", end, isText ? sql.slice(at, end) : inside(end, '"'));
      continue;
    }
    if (c === "`" && (isMy || kind === "sqlite")) {
      const end = quoted("`", false);
      yield give("name", end, inside(end, "`"));
      continue;
    }
    if (c === "[" && kind === "sqlserver") {
      const end = quoted("]", false);
      yield give("name", end, inside(end, "]"));
      continue;
    }
    if (c === "[" && kind === "sqlite") {
      const close = sql.indexOf("]", i);
      const end = close === -1 ? sql.length : close + 1;
      yield give("name", end, sql.slice(at + 1, end - 1));
      continue;
    }
    if (c === "$" && kind === "postgres") {
      const tag = /^\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/u.exec(sql.slice(i, i + 140))?.[0];
      if (tag) {
        const close = sql.indexOf(tag, i + tag.length);
        yield give("text", close === -1 ? sql.length : close + tag.length);
        continue;
      }
    }
    if (/[0-9]/.test(c) || (c === "." && next !== undefined && /[0-9]/.test(next))) {
      const n = /^(?:0[xX][0-9a-fA-F_]+|[0-9_]*\.?[0-9_]*(?:[eE][+-]?[0-9]+)?)/.exec(sql.slice(i, i + 400))![0];
      // `1abc` is a word in MySQL; elsewhere the number ends there.
      const more = isMy && n.search(/[.xX]/) === -1 ? /^[\p{L}\p{N}_$]*/u.exec(sql.slice(i, i + 400))![0] : "";
      yield more.length > n.length ? give("word", i + more.length, more.toLowerCase()) : give("number", i + Math.max(n.length, 1));
      continue;
    }
    if (LETTER.test(String.fromCodePoint(sql.codePointAt(i)!)) || (kind === "sqlserver" && c === "#")) {
      let j = i + 1;
      while (j < sql.length) {
        const letter = String.fromCodePoint(sql.codePointAt(j)!);
        if (!IN_WORD.test(letter) && !(kind === "sqlserver" && /[#@]/.test(letter))) break;
        j += letter.length;
      }
      yield give("word", j, sql.slice(i, j).toLowerCase());
      continue;
    }
    const param = /^(?:@@?[\p{L}\p{N}_$.]+|[$?:][\p{L}\p{N}_]+|\?)/u.exec(sql.slice(i, i + 200))?.[0];
    if (param && !(kind === "postgres" && c !== "$") && !(c === "@" && kind === "sqlite" && param.startsWith("@@"))) {
      yield give("param", i + param.length, param.toLowerCase());
      continue;
    }
    yield give("sign", i + (String.fromCodePoint(sql.codePointAt(i)!).length));
  }
}
