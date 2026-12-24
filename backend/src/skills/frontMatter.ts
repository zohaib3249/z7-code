/**
 * The few lines between two `---` at the top of a file: `key: value`, with a value that is text, `[a, b]`, a list
 * of `- item` lines, or a block of indented text. Lines we don't know stay exactly as they are when a file is saved.
 */
export interface FrontMatter {
  values: Map<string, string | string[]>;
  body: string;
}

/** `message` is for the user. */
export class FrontMatterError extends Error {}

interface Block {
  key: string;
  lines: string[];
}

function split(text: string): { blocks: Block[]; body: string } | null {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return null;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) throw new FrontMatterError('The part at the top starts with "---" but never ends. Add a line with "---" after it.');
  const blocks: Block[] = [];
  lines.slice(1, end).forEach((line, i) => {
    const found = /^([A-Za-z][\w-]*)\s*:(?:\s|$)/.exec(line);
    if (found) {
      if (blocks.some((b) => b.key === found[1])) throw new FrontMatterError(`Line ${i + 2}: "${found[1]}" is there twice.`);
      blocks.push({ key: found[1]!, lines: [line] });
    } else if (line.trim() === "" || /^\s*#/.test(line) || /^\s+\S/.test(line) || /^-\s/.test(line)) {
      if (blocks.length > 0) blocks.at(-1)!.lines.push(line);
      else if (line.trim() !== "" && !/^\s*#/.test(line)) throw new FrontMatterError(`Line ${i + 2} should look like "name: value".`);
      else blocks.push({ key: `#${i}`, lines: [line] });
    } else throw new FrontMatterError(`Line ${i + 2} should look like "name: value".`);
  });
  return { blocks, body: lines.slice(end + 1).join("\n").replace(/^\n+/, "") };
}

function plain(raw: string): string {
  const v = raw.trim();
  if (v.startsWith('"')) {
    try {
      const end = /^"(?:[^"\\]|\\.)*"/.exec(v)?.[0];
      if (end) return String(JSON.parse(end));
    } catch {
      // not a clean quoted text: take it as it is
    }
  }
  const single = /^'((?:[^']|'')*)'/.exec(v);
  if (single) return single[1]!.replaceAll("''", "'");
  return v.replace(/\s+#.*$/, "");
}

function valueOf({ lines }: Block): string | string[] {
  const first = lines[0]!.slice(lines[0]!.indexOf(":") + 1).trim();
  const more = lines.slice(1).filter((l) => l.trim() !== "" && !/^\s*#/.test(l));
  if (first.startsWith("[")) {
    const all = [first, ...more.map((l) => l.trim())].join(" ");
    const inner = /^\[(.*)\]\s*(?:#.*)?$/.exec(all)?.[1];
    if (inner === undefined) throw new FrontMatterError(`The list after "${lines[0]!.split(":")[0]}" has no closing "]".`);
    // Commas inside quotes or braces (`**/*.{ts,tsx}`) don't split.
    return (inner.match(/(?:"(?:[^"\\]|\\.)*"|'[^']*'|\{[^}]*\}|[^,])+/g) ?? []).map(plain).filter((s) => s !== "");
  }
  if (/^[|>][+-]?$/.test(first)) return more.map((l) => l.trim()).join(first.startsWith("|") ? "\n" : " ");
  if (first === "" && more.length > 0 && more.every((l) => /^\s*-\s/.test(l))) return more.map((l) => plain(l.replace(/^\s*-\s/, "")));
  return [plain(first), ...more.map((l) => l.trim())].filter((s) => s !== "").join(" ");
}

/** Throws `FrontMatterError`. A file without the part at the top has no values. */
export function readFrontMatter(text: string): FrontMatter {
  const parts = split(text);
  if (!parts) return { values: new Map(), body: text.replace(/^\uFEFF/, "") };
  return { values: new Map(parts.blocks.filter((b) => !b.key.startsWith("#")).map((b) => [b.key, valueOf(b)])), body: parts.body };
}

const word = (v: string) => (/^[\w./*][\w./* -]*$/.test(v) && !/\s$/.test(v) && !/^(true|false|null|yes|no|\d.*)$/i.test(v) && !v.startsWith("*") ? v : JSON.stringify(v));
const sentence = (v: string) => (/^[A-Za-z]/.test(v) && !/(:\s|:$|\s#|\s$)/.test(v) ? v : JSON.stringify(v));

/** The file with these values set (null = taken out) and, if given, another body. Everything else stays. */
export function writeFrontMatter(text: string, set: Record<string, string | string[] | null>, body?: string): string {
  const parts = split(text);
  const blocks = parts?.blocks ?? [];
  for (const [key, value] of Object.entries(set)) {
    const at = blocks.findIndex((b) => b.key === key);
    if (value === null) {
      if (at >= 0) blocks.splice(at, 1);
      continue;
    }
    if (at >= 0 && JSON.stringify(valueOf(blocks[at]!)) === JSON.stringify(value)) continue;
    const block = { key, lines: [`${key}: ${typeof value === "string" ? sentence(value.replace(/\s*\n\s*/g, " ").trim()) : `[${value.map(word).join(", ")}]`}`] };
    if (at >= 0) blocks[at] = block;
    else blocks.push(block);
  }
  const text2 = (body ?? parts?.body ?? text).replace(/^\n+/, "");
  if (blocks.length === 0) return ending(text2);
  return `---\n${blocks.flatMap((b) => b.lines).join("\n")}\n---\n\n${ending(text2)}`;
}

const ending = (text: string) => (text === "" || text.endsWith("\n") ? text : `${text}\n`);
