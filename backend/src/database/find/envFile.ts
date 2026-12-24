// Reads the text of a `.env` file. Nothing in it is ever run, and no error here says what stands in it.

export interface EnvValue {
  text: string;
  /** It uses a name that is not set in this file, so a part of it is missing. */
  part: boolean;
}

const NAME = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.-]{0,199})[ \t]*(?:=|:[ \t])[ \t]*/;
const MAX_VALUES = 5_000;
/** A reference to a reference to a reference can grow without end. */
const MAX_TEXT = 20_000;
const MAX_STEPS = 500;

interface Written { text: string; /** In single quotes $ stands for itself. */ plain: boolean }

/** The last one of a name counts. */
export function readEnv(text: string): Map<string, EnvValue> {
  const written = new Map<string, Written>();
  if (text.includes("\0")) return new Map();
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  for (let i = 0; i < lines.length && written.size < MAX_VALUES; i += 1) {
    const line = lines[i]!;
    const start = NAME.exec(line);
    if (!start) continue;
    const rest = line.slice(start[0].length);
    const quote = rest[0];
    if (quote === '"' || quote === "'" || quote === "`") {
      const found = quoted(lines, i, rest, quote);
      if (found) {
        written.set(start[1]!, { text: quote === '"' ? unescape(found.text) : found.text, plain: quote !== '"' });
        i = found.last;
        continue;
      }
    }
    // A # inside a word belongs to it: passwords have them.
    written.set(start[1]!, { text: rest.replace(/(^|[ \t])#.*$/s, "").trim(), plain: false });
  }
  return new Map([...written.keys()].map((name) => [name, filled(written, name)]));
}

/** Up to the quote that ends it, also some lines further down. Null = it never ends, so the quote is a letter like others. */
function quoted(lines: readonly string[], at: number, rest: string, quote: string): { text: string; last: number } | null {
  let text = "";
  for (let i = at; i < Math.min(lines.length, at + 100) && text.length < MAX_TEXT; i += 1) {
    const line = i === at ? rest.slice(1) : lines[i]!;
    for (let n = 0; n < line.length; n += 1) {
      if (quote === '"' && line[n] === "\\") n += 1;
      else if (line[n] === quote) return { text: text + line.slice(0, n), last: i };
    }
    text += `${line}\n`;
  }
  return null;
}
/** `\$` stays for `filled`. */
const unescape = (text: string) => text.replace(/\\([nrt"\\])/g, (_, c: string) => ({ n: "\n", r: "\r", t: "\t" })[c] ?? c);

/** With what `$NAME`, `${NAME}` and `${NAME:-other}` stand for. A `$word` that is no name here stays: it is part of a password. */
function filled(all: ReadonlyMap<string, Written>, name: string): EnvValue {
  let part = false;
  let steps = 0;
  const fill = (text: string, over: readonly string[]): string => {
    const out = text.replace(/\\\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?::?-([^{}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (whole, braced?: string, other?: string, bare?: string) => {
      if (whole === "\\$") return "$";
      const of = braced ?? bare!;
      const known = over.includes(of) ? undefined : all.get(of);
      if (known && (steps += 1) <= MAX_STEPS && (known.text !== "" || other === undefined)) return known.plain ? known.text : fill(known.text, [...over, of]);
      if (other !== undefined) return other;
      if (bare !== undefined && !known) return whole;
      part = true;
      return "";
    });
    if (out.length > MAX_TEXT) part = true;
    return out.slice(0, MAX_TEXT);
  };
  const own = all.get(name)!;
  const text = own.plain ? own.text : fill(own.text, [name]);
  return { text, part };
}
