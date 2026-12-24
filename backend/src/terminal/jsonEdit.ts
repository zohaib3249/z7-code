/**
 * Changes one place of a JSON file and leaves every other byte as it is: order, spaces and line ends stay how the user
 * has them. Throws `SyntaxError` when the text is no JSON.
 */
type Path = readonly (string | number)[];
interface Node {
  start: number;
  end: number;
  /** Members of an object or items of a list. `start` = of the key, where there is one. */
  parts: { key: string | number; start: number; value: Node }[] | null;
  list: boolean;
}

function read(text: string): Node {
  JSON.parse(text.replace(/^﻿/, "")); // says what is wrong; from here on the text is right
  let at = text.startsWith("﻿") ? 1 : 0;
  const space = () => {
    while (/\s/.test(text[at] ?? "")) at += 1;
  };
  const word = () => {
    const start = at++;
    while (text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
    at += 1;
    return JSON.parse(text.slice(start, at)) as string;
  };
  const value = (): Node => {
    space();
    const start = at;
    const open = text[at];
    if (open === '"') word();
    else if (open !== "{" && open !== "[") while (at < text.length && !/[\s,\]}]/.test(text[at]!)) at += 1;
    else {
      const parts: NonNullable<Node["parts"]> = [];
      at += 1;
      for (space(); text[at] !== "}" && text[at] !== "]"; space()) {
        if (text[at] === ",") at += 1;
        space();
        const from = at;
        let key: string | number = parts.length;
        if (open === "{") {
          key = word();
          space();
          at += 1;
        }
        const inside = value();
        parts.push({ key, start: from, value: inside });
      }
      at += 1;
      return { start, end: at, parts, list: open === "[" };
    }
    return { start, end: at, parts: null, list: false };
  };
  return value();
}

function find(node: Node, path: Path): Node | null {
  // Of a name that is there twice, the last one counts.
  for (const step of path) {
    const next = node.parts?.findLast((p) => p.key === step);
    if (!next) return null;
    node = next.value;
  }
  return node;
}

export const has = (text: string, path: Path): boolean => find(read(text), path) !== null;

/** Adds `value` at the end of the object (with `key`) or list (`key` null) at `path`. */
export function add(text: string, path: Path, key: string | null, value: unknown): string {
  const node = find(read(text), path);
  if (!node?.parts || node.list !== (key === null)) throw new TypeError("nothing can be added there");
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const unit = /\n([ \t]+)\S/.exec(text)?.[1] ?? "  ";
  const last = node.parts.at(-1);
  const first = node.parts[0];
  const lead = first && /\n([ \t]*)$/.exec(text.slice(0, first.start))?.[1];
  const name = key === null ? "" : `${JSON.stringify(key)}: `;
  // All in one line stays so.
  if (last && lead === undefined) return splice(text, last.value.end, last.value.end, `, ${name}${JSON.stringify(value)}`);
  const line = /(?:^|\n)([ \t]*)[^\n]*$/.exec(text.slice(0, node.start))?.[1] ?? "";
  const indent = lead ?? line + unit;
  const body = `${nl}${indent}${name}${JSON.stringify(value, null, unit).replaceAll("\n", nl + indent)}`;
  return last ? splice(text, last.value.end, last.value.end, `,${body}`) : splice(text, node.start + 1, node.end - 1, `${body}${nl}${line}`);
}

/** Takes out what is at `path`, with its comma. */
export function remove(text: string, path: Path): string {
  const from = find(read(text), path.slice(0, -1));
  const at = from?.parts?.findLastIndex((p) => p.key === path.at(-1)) ?? -1;
  if (at < 0) return text;
  const parts = from!.parts!;
  if (parts.length === 1) return splice(text, from!.start + 1, from!.end - 1, "");
  return at === parts.length - 1 ? splice(text, parts[at - 1]!.value.end, parts[at]!.value.end, "") : splice(text, parts[at]!.start, parts[at + 1]!.start, "");
}

const splice = (text: string, from: number, to: number, put: string) => text.slice(0, from) + put + text.slice(to);
