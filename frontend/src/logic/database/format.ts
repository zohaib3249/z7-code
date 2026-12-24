import type { DbKind } from "../../../../shared/database.ts";
import { statements, tokens, type Token } from "./sql.ts";

const WIDTH = 80;
/** What begins a line of its own. The longest that fits counts. */
const CLAUSES = "WITH RECURSIVE|WITH|SELECT DISTINCT|SELECT|FROM|WHERE|GROUP BY|HAVING|WINDOW|ORDER BY|LIMIT|OFFSET|FETCH|UNION ALL|UNION|INTERSECT|EXCEPT|VALUES|SET|RETURNING|ON CONFLICT|ON DUPLICATE KEY UPDATE|INSERT INTO|DELETE FROM|UPDATE|LEFT OUTER JOIN|RIGHT OUTER JOIN|FULL OUTER JOIN|LEFT JOIN|RIGHT JOIN|FULL JOIN|INNER JOIN|CROSS JOIN|NATURAL JOIN|JOIN".split("|").map((c) => c.split(" ")).sort((a, b) => b.length - a.length);
const LISTS = new Set(["SELECT", "SELECT DISTINCT", "GROUP BY", "ORDER BY", "SET", "VALUES", "RETURNING", "FROM", "WITH", "WITH RECURSIVE", "ON DUPLICATE KEY UPDATE"]);
const RULES = new Set(["WHERE", "HAVING"]);
const LOUD = new Set("AND OR NOT AS ON IN IS NULL LIKE ILIKE BETWEEN EXISTS CASE WHEN THEN ELSE END ASC DESC NULLS USING OVER PARTITION BY".split(" "));

interface Part { head: string; body: Token[] }
const isSign = (t: Token | undefined, text: string) => t?.type === "op" && t.text === text;

/** Lays SQL out in lines. Only space and the case of the words of SQL change; what isn't known stays as it is. */
export function format(text: string, kind: DbKind): string {
  let out = "";
  let at = 0;
  for (const s of statements(text, kind)) {
    const gap = text.slice(at, s.from);
    // The next statement begins on a line of its own.
    out += (at > 0 && /^;[ \t]*$/.test(gap) ? ";\n\n" : gap) + one(s.text, kind);
    at = s.to;
  }
  return out + text.slice(at);
}

function one(sql: string, kind: DbKind): string {
  const all = tokens(sql, kind);
  const first = all.find((t) => t.type !== "comment" && t.text !== "(");
  if (first?.type !== "word" || !["SELECT", "WITH", "INSERT", "UPDATE", "DELETE", "VALUES"].includes(first.value)) return sql;
  const next = block(all, 0, sql);
  // The way back: when a single piece is another one now, nothing was laid out.
  const same = (a: Token[], b: Token[]) => a.length === b.length && a.every((t, i) => t.type === b[i]!.type && (t.type === "word" ? t.value : t.text.trimEnd()) === (t.type === "word" ? b[i]!.value : b[i]!.text.trimEnd()));
  return same(all, tokens(next, kind)) ? next : sql;
}

function block(all: readonly Token[], indent: number, sql: string): string {
  const pad = " ".repeat(indent);
  const lines: string[] = [];
  for (const { head, body } of parts(all)) {
    if (body.length === 0) {
      lines.push(head);
      continue;
    }
    const items = LISTS.has(head) ? splitAt(body, (t) => isSign(t, ",")) : RULES.has(head) ? rules(body) : [body];
    const start = head === "" ? "" : `${head} `;
    const flat = items.map((i) => inline(i, indent, sql));
    const comma = LISTS.has(head) ? "," : "";
    const short = start + flat.join(`${comma} `);
    if (items.length === 1 ? !/^\s*--/.test(flat[0]!) : pad.length + short.length <= WIDTH && !short.includes("\n") && !body.some((t) => t.type === "comment")) lines.push(short);
    else {
      const inner = items.map((i) => inline(i, indent + 2, sql));
      const last = inner.length - 1;
      // A comment to the end of its line takes no comma behind it.
      lines.push([head, ...inner.map((i, n) => `${pad}  ${n === last || comma === "" ? i : withComma(i)}`)].join("\n"));
    }
  }
  return lines.join(`\n${pad}`);
}
const withComma = (item: string): string => {
  const at = /(?:\n[^\n]*)?(?:^|\s)(--|#)[^\n]*$/.exec(item);
  return at ? `${item.slice(0, at.index)},${item.slice(at.index)}` : `${item},`;
};

function parts(all: readonly Token[]): Part[] {
  const out: Part[] = [];
  let now: Part = { head: "", body: [] };
  let deep = 0;
  const words = all.filter((t) => t.type !== "comment");
  const first = words.find((t) => t.text !== "(")?.value;
  for (let i = 0; i < all.length; i++) {
    const t = all[i]!;
    if (isSign(t, "(")) deep++;
    if (isSign(t, ")")) deep--;
    const clause = deep === 0 && t.type === "word" && !isSign(all[i - 1], ".") ? CLAUSES.find((c) => c.every((w, n) => all[i + n]?.type === "word" && all[i + n]!.value === w)) : undefined;
    if (clause && begins(clause, all, i, first)) {
      if (now.head !== "" || now.body.length > 0) out.push(now);
      now = { head: clause.join(" "), body: [] };
      i += clause.length - 1;
    } else now.body.push(t);
  }
  return [...out, now];
}
function begins(clause: readonly string[], all: readonly Token[], i: number, first: string | undefined): boolean {
  const [before, after] = [all[i - 1]?.value, all[i + clause.length]];
  const word = clause.join(" ");
  if (isSign(after, ".")) return false;
  if (word === "FROM") return before !== "DISTINCT";
  if (word === "UPDATE") return i === 0 || isSign(all[i - 1], ")");
  if (word === "SET") return first === "UPDATE" || before === "UPDATE" || first === "WITH";
  if (word === "VALUES") return first !== "UPDATE" && !all.slice(0, i).some((t) => t.value === "DUPLICATE");
  if (word === "WITH") return i === 0;
  return true;
}

function splitAt(all: readonly Token[], ends: (t: Token) => boolean): Token[][] {
  const out: Token[][] = [[]];
  let deep = 0;
  for (const t of all) {
    if (isSign(t, "(") || isSign(t, "[")) deep++;
    if (isSign(t, ")") || isSign(t, "]")) deep--;
    if (deep === 0 && ends(t)) out.push([]);
    else out.at(-1)!.push(t);
  }
  return out;
}
/** Each AND and OR begins a line, but not the AND of a BETWEEN or inside of a CASE. */
function rules(all: readonly Token[]): Token[][] {
  const out: Token[][] = [[]];
  let [deep, cases, between] = [0, 0, false];
  for (const t of all) {
    if (isSign(t, "(")) deep++;
    if (isSign(t, ")")) deep--;
    if (t.type === "word" && deep === 0) {
      if (t.value === "CASE") cases++;
      else if (t.value === "END") cases--;
      else if (t.value === "BETWEEN") between = true;
      else if (t.value === "AND" && between) between = false;
      else if ((t.value === "AND" || t.value === "OR") && cases === 0) out.push([]);
    }
    out.at(-1)!.push(t);
  }
  return out;
}

/** In one line, but a query in brackets gets lines of its own. */
function inline(all: readonly Token[], indent: number, sql: string): string {
  let out = "";
  for (let i = 0; i < all.length; i++) {
    const t = all[i]!;
    const before = all[i - 1];
    const own = before?.type === "comment" && !before.text.startsWith("/*");
    const gap = own ? `\n${" ".repeat(indent)}` : before === undefined || isSign(t, ",") || isSign(t, ")") || isSign(before, "(") ? "" : isSign(before, ",") ? " " : /\s/.test(sql.slice(before.to, t.from)) || t.type === "comment" ? " " : "";
    out += gap;
    if (isSign(t, "(") && all.slice(i + 1).find((n) => n.type !== "comment")?.value.match(/^(SELECT|WITH)$/)) {
      let deep = 1;
      let end = i + 1;
      while (end < all.length && deep > 0) {
        if (isSign(all[end], "(")) deep++;
        if (isSign(all[end], ")")) deep--;
        end++;
      }
      if (deep === 0) {
        const inner = " ".repeat(indent + 2);
        out += `(\n${inner}${block(all.slice(i + 1, end - 1), indent + 2, sql)}\n${" ".repeat(indent)})`;
        i = end - 1;
        continue;
      }
    }
    out += t.type === "word" && LOUD.has(t.value) && !isSign(before, ".") ? t.value : t.type === "comment" ? t.text.trimEnd() : t.text;
  }
  return out;
}
