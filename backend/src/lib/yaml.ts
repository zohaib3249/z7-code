/**
 * The part of YAML our repo.yml files use: maps and lists by indentation, `{a: b}` and `[a, b]`, quoted and plain text
 * (also over several lines), `|` and `>`. Everything is text; `null`, `true` and numbers too. Throws `YamlError` with
 * the line, instead of guessing.
 */
export type Yaml = string | Yaml[] | { [key: string]: Yaml };

/** `message` is for the user. */
export class YamlError extends Error {
  constructor(line: number, what: string) {
    super(`Line ${line}: ${what}`);
  }
}

interface Line {
  n: number;
  indent: number;
  text: string;
}

/** `plainAs` = what a value without quotes is, where `true` and `"true"` are not the same. With it `&name` and `*name` count too. */
export function readYaml(text: string, plainAs?: (text: string, line: number) => Yaml): Yaml {
  const raw = text.replace(/^﻿/, "").split(/\r?\n/);
  const lines: Line[] = [];
  raw.forEach((l, i) => {
    if (/^\s*\t/.test(l)) throw new YamlError(i + 1, "it starts with a tab. Use spaces.");
    const body = l.trim();
    if (body === "" || body.startsWith("#") || body === "---") return;
    lines.push({ n: i + 1, indent: l.length - l.trimStart().length, text: l.trimEnd().trimStart() });
  });
  const reader = new Reader(lines, raw, plainAs);
  const value = reader.block(0);
  reader.end();
  return value;
}

const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#&*!|>%@`"'[\]{},:?-][^#:]*?|[^\s#&*!|>%@`"'[\]{},:?-](?:[^:#]|:(?!\s|$)|(?<!\s)#)*?)\s*:(?=\s|$)/;

class Reader {
  private at = 0;
  private readonly lines: Line[];
  private readonly raw: string[];
  private readonly plainAs: (text: string, line: number) => Yaml;
  /** Parts with a name, to be repeated further down. */
  private readonly named: Map<string, Yaml> | null;

  constructor(lines: Line[], raw: string[], plainAs?: (text: string, line: number) => Yaml) {
    this.lines = lines;
    this.raw = raw;
    this.plainAs = plainAs ?? ((t) => t);
    this.named = plainAs ? new Map() : null;
  }

  end(): void {
    const left = this.lines[this.at];
    if (left) throw new YamlError(left.n, "it is not where it should be. Check the spaces at its start.");
  }

  block(min: number): Yaml {
    const first = this.lines[this.at];
    if (!first || first.indent < min) return "";
    if (/^-(\s|$)/.test(first.text)) return this.list(first.indent);
    if (KEY.test(first.text)) return this.map(first.indent);
    this.at += 1;
    return this.value(first.text, first, first.indent - 1);
  }

  private list(indent: number): Yaml[] {
    const out: Yaml[] = [];
    for (let line = this.lines[this.at]; line && line.indent === indent && /^-(\s|$)/.test(line.text); line = this.lines[this.at]) {
      const rest = line.text.slice(1).trimStart();
      if (rest === "" || rest.startsWith("#")) {
        this.at += 1;
        out.push(this.block(indent + 1));
        continue;
      }
      const inner = indent + line.text.length - rest.length;
      if (KEY.test(rest) || /^-(\s|$)/.test(rest)) {
        // The map or list starts right behind the dash.
        this.lines[this.at] = { n: line.n, indent: inner, text: rest };
        out.push(this.block(inner));
      } else {
        this.at += 1;
        out.push(this.value(rest, line, indent));
      }
    }
    return out;
  }

  private map(indent: number): { [key: string]: Yaml } {
    const out: { [key: string]: Yaml } = Object.create(null) as { [key: string]: Yaml };
    for (let line = this.lines[this.at]; line && line.indent === indent; line = this.lines[this.at]) {
      const found = KEY.exec(line.text);
      if (!found) break;
      const key = scalar(found[1]!, line.n);
      if (key in out) throw new YamlError(line.n, `"${key}" is there twice.`);
      const rest = line.text.slice(found[0].length).trimStart();
      this.at += 1;
      if (rest === "" || rest.startsWith("#")) {
        const next = this.lines[this.at];
        // A list may stand as far left as its name.
        out[key] = next && next.indent === indent && /^-(\s|$)/.test(next.text) ? this.list(indent) : this.block(indent + 1);
      } else out[key] = this.value(rest, line, indent);
    }
    return out;
  }

  /** A value that starts on `line`; lines further in than `indent` can belong to it. */
  private value(text: string, line: Line, indent: number): Yaml {
    const name = this.named && /^([&*])([\w-]+)\s*(.*)$/.exec(text);
    if (name && name[1] === "&") {
      const next = this.lines[this.at];
      const own = name[3] !== "" && !name[3]!.startsWith("#") ? this.value(name[3]!, line, indent) : next && next.indent === indent && /^-(\s|$)/.test(next.text) && !/^-/.test(line.text) ? this.list(indent) : this.block(indent + 1);
      this.named!.set(name[2]!, own);
      return own;
    }
    if (name) {
      const own = this.named!.get(name[2]!);
      if (own === undefined) throw new YamlError(line.n, `there is no part called “${name[2]}” further up.`);
      return own;
    }
    if (/^[|>][+-]?\d*\s*(#.*)?$/.test(text)) return this.long(text[0] === "|", line, indent);
    if (/^[[{]/.test(text)) {
      let all = text;
      for (;;) {
        const flow = new Flow(all, line.n, this.plainAs);
        const value = flow.read();
        if (value !== undefined) return value;
        const next = this.lines[this.at];
        if (!next || next.indent <= indent) throw new YamlError(line.n, `the "${text[0]}" is never closed.`);
        all += ` ${next.text}`;
        this.at += 1;
      }
    }
    if (/^["']/.test(text)) {
      let all = text;
      while (!closed(all)) {
        const next = this.lines[this.at];
        if (!next || next.indent <= indent) throw new YamlError(line.n, "a quote is never closed.");
        all += ` ${next.text}`;
        this.at += 1;
      }
      return scalar(all, line.n);
    }
    let all = plain(text);
    for (let next = this.lines[this.at]; next && next.indent > indent; next = this.lines[this.at]) {
      if (KEY.test(next.text)) throw new YamlError(next.n, 'it is not clear where it belongs. Put text with ": " in it in quotes.');
      all += ` ${plain(next.text)}`;
      this.at += 1;
    }
    if (/:(\s|$)/.test(all)) throw new YamlError(line.n, 'text with ": " in it needs quotes.');
    return this.plainAs(all, line.n);
  }

  private long(keep: boolean, line: Line, indent: number): string {
    const out: string[] = [];
    let inner: number | null = null;
    let n = line.n; // the raw line after this one
    for (; n < this.raw.length; n += 1) {
      const l = this.raw[n]!;
      if (l.trim() === "") {
        out.push("");
        continue;
      }
      const at = l.length - l.trimStart().length;
      if (at <= indent) break;
      inner ??= at;
      out.push(l.slice(Math.min(at, inner)));
    }
    while (this.lines[this.at] && this.lines[this.at]!.n <= n) this.at += 1;
    return (keep ? out.join("\n") : out.join(" ").replace(/ {2,}/g, "\n")).trim();
  }
}

/** Reads `{…}` or `[…]`; undefined = it goes on in the next line. */
class Flow {
  private i = 0;
  private readonly s: string;
  private readonly n: number;
  private readonly plainAs: (text: string, line: number) => Yaml;

  constructor(s: string, n: number, plainAs: (text: string, line: number) => Yaml) {
    this.s = s;
    this.n = n;
    this.plainAs = plainAs;
  }

  read(): Yaml | undefined {
    try {
      const value = this.one();
      const rest = this.s.slice(this.i).trim();
      if (rest !== "" && !rest.startsWith("#")) throw new YamlError(this.n, `there is something after the closing bracket: ${rest.slice(0, 40)}`);
      return value;
    } catch (err) {
      if (err === OPEN) return undefined;
      throw err;
    }
  }

  private skip(): void {
    while (/\s/.test(this.s[this.i] ?? "")) this.i += 1;
  }

  private one(): Yaml {
    this.skip();
    const c = this.s[this.i];
    if (c === undefined) throw OPEN;
    if (c === "[") {
      this.i += 1;
      const out: Yaml[] = [];
      for (;;) {
        this.skip();
        if (this.s[this.i] === "]") return (this.i += 1), out;
        out.push(this.one());
        this.comma("]");
      }
    }
    if (c === "{") {
      this.i += 1;
      const out: { [key: string]: Yaml } = Object.create(null) as { [key: string]: Yaml };
      for (;;) {
        this.skip();
        if (this.s[this.i] === "}") return (this.i += 1), out;
        const key = this.word(true);
        this.skip();
        if (this.s[this.i] === undefined) throw OPEN;
        if (this.s[this.i] === ":") {
          this.i += 1;
          this.skip();
          out[key] = /[,}]/.test(this.s[this.i] ?? "") ? "" : this.one();
        } else out[key] = "";
        this.comma("}");
      }
    }
    return /["']/.test(c) ? this.word(false) : this.plainAs(this.word(false), this.n);
  }

  private comma(end: string): void {
    this.skip();
    const c = this.s[this.i];
    if (c === undefined) throw OPEN;
    if (c === ",") this.i += 1;
    else if (c !== end) throw new YamlError(this.n, `a comma or "${end}" is missing.`);
  }

  private word(key: boolean): string {
    const rest = this.s.slice(this.i);
    const quoted = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')/.exec(rest)?.[1];
    if (quoted) return (this.i += quoted.length), scalar(quoted, this.n);
    if (/^["']/.test(rest)) throw OPEN;
    const plainText = (key ? /^(?:[^,[\]{}:]|:(?!\s|$|,|\}))+/ : /^(?:[^,[\]{}:]|:(?!\s|$))+/).exec(rest)?.[0] ?? "";
    if (plainText.trim() === "") throw new YamlError(this.n, `it can't be read at: ${rest.slice(0, 40)}`);
    this.i += plainText.length;
    return plainText.trim();
  }
}
const OPEN = Symbol("goes on");

const closed = (text: string) => /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*(#.*)?$/.test(text);
const plain = (text: string) => text.replace(/\s+#.*$/, "");

function scalar(text: string, n: number): string {
  const t = text.trim();
  if (t.startsWith('"')) {
    const end = /^"(?:[^"\\]|\\.)*"/.exec(t)?.[0];
    try {
      if (end) return String(JSON.parse(end.replaceAll("\t", " ")));
    } catch {
      throw new YamlError(n, "the text in quotes can't be read.");
    }
  }
  if (t.startsWith("'")) return /^'((?:[^']|'')*)'/.exec(t)![1]!.replaceAll("''", "'");
  return plain(t);
}
