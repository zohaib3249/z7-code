import { type Reads, type Word, wordsOf } from "./words.ts";

export interface Statement {
  sql: string;
  /** Where it starts in the whole text. */
  at: number;
  words: Word[];
}

const STARTS_BLOCK = new Set(["loop", "while", "repeat", "if"]);
/** After these a new statement begins inside a MySQL routine. */
const BEFORE_STATEMENT = new Set([";", ":", "begin", "then", "else", "do", "loop", "repeat"]);

/** Several statements in one text, each with its place. */
export function split(sql: string, reads: Reads): Statement[] {
  if (reads.kind === "sqlserver") return batches(sql, reads);
  const found: Statement[] = [];
  let words: Word[] = [];
  let end = ";";
  let from = 0;
  const cut = () => {
    if (words.length > 0) found.push({ sql: sql.slice(words[0]!.at, words.at(-1)!.end), at: words[0]!.at, words });
    words = [];
  };
  for (;;) {
    let block = 0;
    let parens = 0;
    let again = false;
    for (const word of wordsOf(sql, reads, from)) {
      if (reads.kind === "mysql" && words.length === 0 && word.is === "word" && word.text === "delimiter") {
        // A word of MySQL's own program, not of its language: to the end of the line.
        const line = /^delimiter[ \t]+(\S+)[^\n]*/i.exec(sql.slice(word.at));
        if (line) {
          end = line[1]!;
          from = word.at + line[0].length;
          again = true;
          break;
        }
      }
      // Also right behind a word: `END$$` is one word to MySQL.
      const ends = end === ";" || word.is === "text" ? -1 : sql.slice(word.at, word.end + end.length - 1).indexOf(end);
      if (ends !== -1) {
        if (ends > 0) words.push({ ...word, text: word.text.slice(0, ends), end: word.at + ends });
        cut();
        from = word.at + ends + end.length;
        again = true;
        break;
      }
      if (end === ";" && word.text === ";" && word.is === "sign" && block === 0 && parens === 0 && !(reads.kind === "sqlite" && inTrigger(words))) {
        cut();
        parens = 0;
        continue;
      }
      if (reads.kind === "postgres" && word.is === "sign") {
        if (word.text === "(") parens += 1;
        if (word.text === ")") parens = Math.max(0, parens - 1);
      }
      if (reads.kind === "postgres") block = atomic(words, word, block);
      if (reads.kind === "mysql") block = routine(words, word, block);
      words.push(word);
    }
    if (!again) break;
  }
  cut();
  return found;
}

const isWord = (w: Word | undefined, ...texts: string[]) => w?.is === "word" && texts.includes(w.text);

/** SQLite ends a trigger at `; END`, like its own program does. */
function inTrigger(words: readonly Word[]): boolean {
  if (!isWord(words[0], "create") || !words.slice(1, 3).some((w) => isWord(w, "trigger"))) return false;
  return !(isWord(words.at(-1), "end") && words.at(-2)?.text === ";");
}

/** Postgres: `BEGIN ATOMIC … END` of a function holds statements. */
function atomic(words: readonly Word[], word: Word, block: number): number {
  if (word.is !== "word") return block;
  if (block === 0) return word.text === "atomic" && isWord(words.at(-1), "begin") && isWord(words[0], "create") ? 1 : 0;
  if (word.text === "case") return block + 1;
  return word.text === "end" ? block - 1 : block;
}

/** MySQL: the body of a routine, also without DELIMITER. */
function routine(words: readonly Word[], word: Word, block: number): number {
  if (word.is !== "word" || !isWord(words[0], "create")) return block;
  if (block === 0 && !words.slice(1, 14).some((w) => isWord(w, "procedure", "function", "trigger", "event"))) return 0;
  const last = words.at(-1);
  if (word.text === "end") return Math.max(0, block - 1);
  if (isWord(last, "end")) return block;
  if (word.text === "begin") return block + 1;
  if (block === 0) return 0;
  if (word.text === "case") return block + 1;
  return STARTS_BLOCK.has(word.text) && last !== undefined && BEFORE_STATEMENT.has(last.text) ? block + 1 : block;
}

/** SQL Server gets whole batches; `GO` on a line of its own ends one and is no part of its language. */
function batches(sql: string, reads: Reads): Statement[] {
  const found: Statement[] = [];
  let words: Word[] = [];
  let skip = -1;
  const cut = (times: number) => {
    if (words.length > 0) for (let n = 0; n < times; n += 1) found.push({ sql: sql.slice(words[0]!.at, words.at(-1)!.end), at: words[0]!.at, words });
    words = [];
  };
  for (const word of wordsOf(sql, reads)) {
    if (word.at < skip) continue;
    if (word.is === "word" && word.text === "go") {
      const start = sql.lastIndexOf("\n", word.at - 1) + 1;
      const stop = sql.indexOf("\n", word.at);
      const line = /^\s*go(?:\s+(\d{1,4}))?\s*;?\s*(?:--.*)?$/i.exec(sql.slice(start, stop === -1 ? sql.length : stop));
      if (line) {
        cut(Math.min(Number(line[1] ?? 1), 100));
        skip = stop === -1 ? sql.length : stop;
        continue;
      }
    }
    words.push(word);
  }
  cut(1);
  return found;
}
