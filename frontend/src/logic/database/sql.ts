import type { DbKind } from "../../../../shared/database.ts";

/** A piece of a statement. `value` = a name without its quotes, or a word in capitals. */
export interface Token {
  type: "word" | "quoted" | "string" | "number" | "comment" | "op";
  text: string;
  value: string;
  from: number;
  to: number;
}

const WORD = /[\p{L}_@#$][\p{L}\p{N}_@#$]*/uy;
const NUMBER = /\d[\w.]*/y;
const DOLLAR = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy;
const at = (re: RegExp, text: string, i: number): string | null => {
  re.lastIndex = i;
  return re.exec(text)?.[0] ?? null;
};

/** Where a text in quotes that begins at `i` ends. What is never closed goes on to the end. */
function closed(text: string, i: number, end: string, backslash: boolean): number {
  for (let j = i + 1; j < text.length; j++) {
    if (backslash && text[j] === "\\") j++;
    else if (text[j] === end) {
      if (text[j + 1] === end) j++;
      else return j + 1;
    }
  }
  return text.length;
}

export function tokens(text: string, kind: DbKind): Token[] {
  const out: Token[] = [];
  let i = 0;
  const add = (type: Token["type"], to: number, value?: string) => {
    const piece = text.slice(i, to);
    out.push({ type, text: piece, value: value ?? piece, from: i, to });
    i = to;
  };
  while (i < text.length) {
    const c = text[i]!;
    const two = text.slice(i, i + 2);
    if (/\s/.test(c)) i++;
    else if (two === "--" || (c === "#" && kind === "mysql")) {
      const end = text.indexOf("\n", i);
      add("comment", end < 0 ? text.length : end);
    } else if (two === "/*") {
      let deep = 0;
      let j = i;
      do {
        const open = kind === "postgres" ? text.indexOf("/*", j) : deep === 0 ? i : -1;
        const close = text.indexOf("*/", j + (deep === 0 ? 2 : 0));
        if (open >= 0 && (open < close || close < 0)) {
          deep++;
          j = open + 2;
        } else if (close >= 0) {
          deep--;
          j = close + 2;
        } else j = text.length;
      } while (deep > 0 && j < text.length);
      add("comment", j);
    } else if (c === "'") add("string", closed(text, i, "'", kind === "mysql" || (kind === "postgres" && /(^|[^\w])e$/i.test(text.slice(Math.max(0, i - 2), i)))));
    else if (c === '"' && kind === "mysql") add("string", closed(text, i, '"', true));
    else if (c === '"' || c === "`" || (c === "[" && (kind === "sqlserver" || kind === "sqlite"))) {
      const end = c === "[" ? "]" : c;
      const to = closed(text, i, end, false);
      add("quoted", to, text.slice(i + 1, text[to - 1] === end && to > i + 1 ? to - 1 : to).replaceAll(end + end, end));
    } else if (c === "$" && kind === "postgres" && at(DOLLAR, text, i) !== null) {
      const mark = at(DOLLAR, text, i)!;
      const end = text.indexOf(mark, i + mark.length);
      add("string", end < 0 ? text.length : end + mark.length);
    } else {
      const number = at(NUMBER, text, i);
      const word = number === null ? at(WORD, text, i) : null;
      if (number !== null) add("number", i + number.length);
      else if (word !== null) add("word", i + word.length, word.toUpperCase());
      else add("op", i + 1);
    }
  }
  return out;
}

export interface Statement {
  /** Without the ";" and the space around it. */
  from: number;
  to: number;
  text: string;
}

/** Those with a body: a ";" between BEGIN and END does not end them. */
const BODY = new Set(["TRIGGER", "PROCEDURE", "PROC", "FUNCTION", "EVENT"]);

export function statements(text: string, kind: DbKind): Statement[] {
  const out: Statement[] = [];
  let part: Token[] = [];
  let deep = 0;
  const end = () => {
    const [first, last] = [part[0], part.at(-1)];
    if (first && last) out.push({ from: first.from, to: last.to, text: text.slice(first.from, last.to) });
    part = [];
    deep = 0;
  };
  for (const t of tokens(text, kind)) {
    if (t.type === "comment") continue;
    const alone = kind === "sqlserver" && t.value === "GO" && /(^|\n)[ \t]*$/.test(text.slice(0, t.from)) && /^[ \t\d]*(\r?\n|$)/.test(text.slice(t.to));
    if (alone) {
      end();
      continue;
    }
    if (t.text === ";" && deep === 0) {
      end();
      continue;
    }
    part.push(t);
    if (t.type !== "word" || !["CREATE", "ALTER"].includes(part[0]!.value) || !part.slice(0, 8).some((p) => BODY.has(p.value))) continue;
    const before = part.at(-2)?.value;
    // "END IF", "END LOOP" close what has no word here, "END CASE" the one of its CASE.
    if (t.value === "BEGIN" || (t.value === "CASE" && before !== "END")) deep++;
    else if (t.value === "END" && !/^\s*(if|loop|while|repeat)\b/i.test(text.slice(t.to))) deep = Math.max(0, deep - 1);
  }
  end();
  return out;
}

/** The statement the cursor is in or right behind; on empty lines the one before. */
export function statementAt(text: string, offset: number, kind: DbKind): Statement | null {
  const all = statements(text, kind);
  let best: Statement | null = null;
  for (const s of all) {
    const sameLine = s.from > offset && !text.slice(offset, s.from).includes("\n") && (best === null || text.slice(best.to, offset).includes("\n"));
    if (s.from <= offset || sameLine) best = s;
  }
  return best ?? all[0] ?? null;
}

const RESERVED = new Set(
  "ALL ANALYSE ANALYZE AND ANY ARRAY AS ASC BETWEEN BY CASE CAST CHECK COLLATE COLUMN CONSTRAINT CREATE CROSS CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER DATABASE DEFAULT DELETE DESC DISTINCT DO DROP ELSE END EXCEPT EXISTS FALSE FETCH FOR FOREIGN FROM FULL GRANT GROUP HAVING IN INDEX INNER INSERT INTERSECT INTO IS JOIN KEY LEFT LIKE LIMIT NATURAL NOT NULL OFFSET ON OR ORDER OUTER PRIMARY REFERENCES RIGHT SELECT SET TABLE THEN TO TRUE UNION UNIQUE UPDATE USER USING VALUES VIEW WHEN WHERE WINDOW WITH".split(" "),
);

/** A name as it has to be written: in quotes only when it needs them. */
export function quoteName(name: string, kind: DbKind): string {
  const plain = kind === "postgres" ? /^[a-z_][a-z0-9_$]*$/ : /^[A-Za-z_][A-Za-z0-9_$]*$/;
  if (plain.test(name) && !RESERVED.has(name.toUpperCase())) return name;
  if (kind === "mysql") return `\`${name.replaceAll("`", "``")}\``;
  if (kind === "sqlserver") return `[${name.replaceAll("]", "]]")}]`;
  return `"${name.replaceAll('"', '""')}"`;
}

const USUAL: Record<DbKind, string | null> = { postgres: "public", sqlserver: "dbo", mysql: null, sqlite: null };
/** With its schema, unless that is the one that is looked in anyway. */
export const tableName = (schema: string | null, name: string, kind: DbKind): string => (schema === null || schema === USUAL[kind] ? "" : `${quoteName(schema, kind)}.`) + quoteName(name, kind);

export const quoteText = (value: string, kind: DbKind): string => `'${(kind === "mysql" ? value.replaceAll("\\", "\\\\") : value).replaceAll("'", "''")}'`;

export const firstRows = (schema: string | null, name: string, kind: DbKind): string => (kind === "sqlserver" ? `SELECT TOP 100 * FROM ${tableName(schema, name, kind)};` : `SELECT * FROM ${tableName(schema, name, kind)} LIMIT 100;`);

export const selectOf = (schema: string | null, name: string, columns: readonly string[], kind: DbKind): string => `SELECT\n${columns.map((c) => `  ${quoteName(c, kind)}`).join(",\n")}\nFROM ${tableName(schema, name, kind)};`;
