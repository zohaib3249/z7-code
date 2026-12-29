// Colours for code. Not a parser: comments, strings, numbers, words and tags, line by line, quick on long files.

export type TokenKind = "comment" | "string" | "number" | "keyword" | "type" | "call" | "tag" | "attribute" | "heading" | "plain";
export interface Token {
  kind: TokenKind;
  text: string;
}

interface Language {
  words: ReadonlySet<string>;
  line: string[];
  block: [open: string, close: string] | null;
  /** What begins and ends a text. The ones in `long` may go over several lines. */
  quotes: string[];
  long: string[];
  /** Words in small or capital letters are the same. */
  loose?: boolean;
  /** `<div class=…>` */
  tags?: boolean;
  /** `key:` at the start of a line. */
  keys?: boolean;
}

const set = (words: string) => new Set(words.split(" "));
const JS = set("abstract as async await break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in infer instanceof interface is keyof let namespace new null of override private protected public readonly return satisfies set static super switch this throw true try type typeof undefined var void while with yield");
const PY = set("and as assert async await break case class continue def del elif else except False finally for from global if import in is lambda match None nonlocal not or pass raise return self True try while with yield");
const GO = set("break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var");
const RUST = set("as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while");
const C = set("abstract auto bool boolean break byte case catch char class const constexpr continue default delete do double else enum explicit export extends extern false final finally float for foreach goto if implements import in include inline instanceof int interface internal is long namespace new null nullptr operator out override package private protected public readonly ref return sealed short signed sizeof static string struct super switch template this throw throws true try typedef typename union unsigned using var virtual void volatile while");
const KOTLIN = set("abstract as break by class companion const continue data do else enum extension false final for fun func guard if import in init inline interface internal is it lateinit let nil null object open override package private protected public return sealed self static struct super suspend switch case this throw throws true try val var when where while");
const RUBY = set("alias and begin break case class def do else elsif end ensure false for if in module next nil not or raise redo require rescue retry return self super then true undef unless until when while yield attr_accessor attr_reader private public");
const PHP = set("abstract and array as break case catch class const continue declare default do echo else elseif extends false final finally fn for foreach function global if implements include interface match namespace new null or private protected public readonly require require_once return static switch this throw trait true try use var while yield");
const SQL = set("add all alter and any as asc begin between bigint boolean by case cast check column commit constraint create cross database default delete desc distinct drop else end exists false foreign from full function grant group having if ilike in index inner insert int integer into is join key left like limit not null numeric offset on or order outer over partition primary references replace returning right rollback select serial set table text then timestamp to transaction trigger true truncate union unique update using uuid values varchar view when where window with");
const SHELL = set("alias break case cd continue declare do done echo elif else esac exit export fi for function if in local read return select set shift source then trap unset until while");
const TF = set("data dynamic false for for_each in locals module null output provider resource terraform true variable");
const NONE = set("true false null yes no on off");
const slashes = { line: ["//"], block: ["/*", "*/"] as [string, string], quotes: ['"', "'"], long: [] as string[] };

const js: Language = { ...slashes, words: JS, long: ["`"], tags: true };
const c: Language = { ...slashes, words: C };
const markup: Language = { words: new Set(), line: [], block: ["<!--", "-->"], quotes: ['"', "'"], long: [], tags: true };
const yaml: Language = { words: NONE, line: ["#"], block: null, quotes: ['"', "'"], long: [], keys: true };
const shell: Language = { words: SHELL, line: ["#"], block: null, quotes: [], long: ['"', "'"] };
const css: Language = { words: set("important media import supports keyframes layer apply theme from to and not"), line: ["//"], block: ["/*", "*/"], quotes: ['"', "'"], long: [], keys: true };

const LANGUAGES: Record<string, Language> = {
  js, jsx: js, ts: js, tsx: js, mjs: js, cjs: js, mts: js, cts: js, vue: js, svelte: js, astro: js,
  json: { ...slashes, words: NONE, quotes: ['"'] }, jsonc: { ...slashes, words: NONE, quotes: ['"'] },
  c, h: c, cc: c, cpp: c, hpp: c, cs: c, java: c, scala: c, dart: c, proto: c, m: c, groovy: c, gradle: c, sol: c,
  go: { ...slashes, words: GO, long: ["`"] },
  rs: { ...slashes, words: RUST, quotes: ['"'] },
  kt: { ...slashes, words: KOTLIN }, kts: { ...slashes, words: KOTLIN }, swift: { ...slashes, words: KOTLIN, quotes: ['"'] },
  php: { ...slashes, line: ["//", "#"], words: PHP },
  py: { words: PY, line: ["#"], block: null, quotes: ['"', "'"], long: ['"""', "'''"] }, pyi: { words: PY, line: ["#"], block: null, quotes: ['"', "'"], long: ['"""', "'''"] },
  rb: { words: RUBY, line: ["#"], block: null, quotes: ['"', "'"], long: [] },
  sql: { words: SQL, line: ["--"], block: ["/*", "*/"], quotes: ["'", '"'], long: [], loose: true },
  sh: shell, bash: shell, zsh: shell, fish: shell, dockerfile: { ...shell, words: set("FROM RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG AS HEALTHCHECK SHELL") }, makefile: shell,
  tf: { words: TF, line: ["#", "//"], block: ["/*", "*/"], quotes: ['"'], long: [] }, hcl: { words: TF, line: ["#", "//"], block: ["/*", "*/"], quotes: ['"'], long: [] },
  yml: yaml, yaml, toml: { ...yaml, long: ['"""', "'''"] }, ini: { ...yaml, line: [";", "#"] }, env: yaml, properties: yaml, editorconfig: yaml, gitignore: { ...yaml, words: new Set(), quotes: [], keys: false },
  graphql: { words: set("type input interface union enum scalar query mutation subscription fragment on schema extend implements directive true false null"), line: ["#"], block: null, quotes: ['"'], long: ['"""'] },
  prisma: { ...slashes, words: set("model enum datasource generator type true false") },
  html: markup, htm: markup, xml: markup, svg: markup, plist: markup, csproj: markup,
  css, scss: css, less: css,
  md: { words: new Set(), line: [], block: ["<!--", "-->"], quotes: [], long: ["```"] }, mdx: { words: new Set(), line: [], block: ["<!--", "-->"], quotes: [], long: ["```"] },
};

export function languageOf(path: string): string | null {
  const name = path.split("/").at(-1)!.toLowerCase();
  if (/^dockerfile|\.dockerfile$/.test(name)) return "dockerfile";
  if (name === "makefile" || name === "justfile") return "makefile";
  const end = name.split(".").at(-1)!;
  return Object.hasOwn(LANGUAGES, end) ? end : null;
}

/** What is still open at the end of a line: the sign that closes it, and what it is. */
export type Open = { close: string; kind: "comment" | "string" } | null;

/** Longer lines are made by programs; they stay plain. */
const MAX_LINE = 2000;
const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
const NUMBER = /(?:0[xob][\da-f_]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)\w*/iy;
const TAG = /<\/?[A-Za-z][\w.:-]*/y;
const KEY = /^(\s*(?:- )?)([\w.$@/-]+|"[^"]*")(?=\s*[:=])/;

/** One line. `open` = what the line before left open. */
export function tokensOf(line: string, language: string | null, open: Open = null): { tokens: Token[]; open: Open } {
  const lang = language === null ? undefined : LANGUAGES[language];
  if (!lang || line.length > MAX_LINE) return { tokens: line === "" ? [] : [{ kind: "plain", text: line }], open: lang ? open : null };
  const out: Token[] = [];
  const add = (kind: TokenKind, text: string) => {
    if (text === "") return;
    const last = out.at(-1);
    if (last?.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  let at = 0;
  const until = (close: string, kind: "comment" | "string", from: number): Open => {
    let end = line.indexOf(close, from);
    while (end > 0 && kind === "string" && close.length === 1 && escaped(line, end)) end = line.indexOf(close, end + 1);
    const to = end === -1 ? line.length : end + close.length;
    add(kind, line.slice(at, to));
    at = to;
    return end === -1 ? { close, kind } : null;
  };
  if (open) {
    open = until(open.close, open.kind, 0);
    if (open) return { tokens: out, open };
  } else {
    if ((language === "md" || language === "mdx") && /^#{1,6} /.test(line)) return { tokens: [{ kind: "heading", text: line }], open: null };
    const key = lang.keys ? KEY.exec(line) : null;
    if (key) {
      add("plain", key[1]!);
      add("attribute", key[2]!);
      at = key[0].length;
    }
  }
  const starts = (sign: string) => line.startsWith(sign, at);
  let inTag = false;
  while (at < line.length) {
    const c = line[at]!;
    if (lang.line.some((s) => starts(s) && (s !== "#" || at === 0 || /\s/.test(line[at - 1]!)) && (s !== "//" || line[at - 1] !== ":"))) {
      add("comment", line.slice(at));
      break;
    }
    if (lang.block && starts(lang.block[0])) {
      open = until(lang.block[1], "comment", at + lang.block[0].length);
      continue;
    }
    const long = lang.long.find(starts);
    if (long) {
      open = until(long, "string", at + long.length);
      continue;
    }
    if (lang.quotes.includes(c)) {
      const wasAt = at;
      const left = until(c, "string", at + 1);
      // An apostrophe in plain words opens nothing.
      if (left && c === "'") {
        out.pop();
        at = wasAt + 1;
        add("plain", c);
      }
      continue;
    }
    if (lang.tags && c === "<") {
      TAG.lastIndex = at;
      const tag = TAG.exec(line);
      if (tag && (at === 0 || !/[\w)]/.test(line[at - 1]!))) {
        add("tag", tag[0]);
        at += tag[0].length;
        inTag = true;
        continue;
      }
    }
    if (inTag && (c === ">" || starts("/>"))) {
      const sign = c === ">" ? ">" : "/>";
      add("tag", sign);
      at += sign.length;
      inTag = false;
      continue;
    }
    NUMBER.lastIndex = at;
    const number = /\d/.test(c) ? NUMBER.exec(line) : null;
    if (number) {
      add("number", number[0]);
      at += number[0].length;
      continue;
    }
    WORD.lastIndex = at;
    const word = WORD.exec(line)?.[0];
    if (word) {
      const next = line[at + word.length];
      const isKeyword = lang.words.has(lang.loose ? word.toLowerCase() : word) && line[at - 1] !== ".";
      add(isKeyword ? "keyword" : inTag && next === "=" ? "attribute" : next === "(" ? "call" : /^\p{Lu}/u.test(word) && lang.words.size > 0 ? "type" : "plain", word);
      at += word.length;
      continue;
    }
    add("plain", c);
    at += 1;
  }
  return { tokens: out, open };
}

function escaped(line: string, at: number): boolean {
  let n = 0;
  while (line[at - 1 - n] === "\\") n += 1;
  return n % 2 === 1;
}

/**
 * A piece from the middle of a file may begin inside a comment or a text over several lines. Nobody says so, but what ends
 * there without a beginning does. `lines` = the piece.
 */
export function openBefore(lines: readonly string[], language: string | null): Open {
  const lang = language === null ? undefined : LANGUAGES[language];
  if (!lang) return null;
  if (lang.block) {
    const [open, close] = lang.block;
    const first = lines.find((l) => l.includes(open) || l.trimEnd().endsWith(close));
    if (first !== undefined && first.trimEnd().endsWith(close) && !first.includes(open)) return { close, kind: "comment" };
    // The rows of a long comment, whose end is further down.
    if (open === "/*" && first === undefined && /^\s*\* /.test(lines.find((l) => l.trim() !== "") ?? "")) return { close, kind: "comment" };
  }
  for (const close of lang.long.filter((q) => q.length === 3)) {
    const signs = lines.map((l) => l.split(close).length - 1);
    const at = signs.findIndex((n) => n > 0);
    if (at === -1 || signs[at] !== 1) continue;
    const [before = "", after = ""] = lines[at]!.split(close).map((s) => s.trim());
    const ends = before !== "" ? !/(?:[=(,[{:]|\breturn)\s*[rbfu]{0,2}$|^[rbfu]{1,2}$/i.test(before) : after !== "" ? /^[).,%;\]}]/.test(after) : signs.reduce((a, b) => a + b, 0) % 2 === 1;
    if (ends) return { close, kind: "string" };
  }
  return null;
}

/** The colours of a whole file, worked out only as far as somebody looks. */
export class Highlighted {
  readonly lines: string[];
  private readonly language: string | null;
  private readonly done: Token[][] = [];
  private open: Open = null;

  constructor(text: string, path: string) {
    this.lines = text.split(/\r?\n/);
    // A file normally ends with a new line, which is not a line of its own.
    if (this.lines.length > 1 && this.lines.at(-1) === "") this.lines.pop();
    this.language = languageOf(path);
  }

  tokens(line: number): Token[] {
    while (this.done.length <= line && this.done.length < this.lines.length) {
      const { tokens, open } = tokensOf(this.lines[this.done.length]!, this.language, this.open);
      this.done.push(tokens);
      this.open = open;
    }
    return this.done[line] ?? [];
  }
}
