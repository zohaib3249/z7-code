/** A piece of a line as the editor's own colours have it: from which letter on, and what it is. */
export interface Piece {
  offset: number;
  type: string;
}
/** Line and column from 0, how long, and what it looks like. */
export type Guess = [line: number, column: number, length: number, kind: string];

const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/gu;
const NAMES = /^(identifier|variable|type|)(\.|$)/;
const MAKES_TYPE = new Set(["class", "struct", "interface", "trait", "enum", "type", "extends", "implements", "protocol", "record", "impl"]);
const MAKES_FUNCTION = new Set(["def", "function", "func", "fn", "fun", "sub"]);
const MAKES_SPACE = new Set(["namespace", "package", "module", "mod"]);
const LANGUAGE = new Set(["self", "this", "cls", "super"]);

/**
 * What a name in the code most likely is, told by how it is written: `call(`, `Class`, `CONSTANT`, `.field`. For languages
 * nobody here knows better. Words, texts and comments keep the editor's own colours.
 */
export function guessKinds(lines: readonly string[], pieces: readonly (readonly Piece[])[]): Guess[] {
  const out: Guess[] = [];
  lines.forEach((line, n) => {
    const own = pieces[n] ?? [];
    let i = 0;
    for (const m of line.matchAll(WORD)) {
      while (i + 1 < own.length && own[i + 1]!.offset <= m.index) i++;
      const type = own[i]?.type.replace(/\.[^.]*$/, "") ?? "";
      const [word] = m;
      if (!NAMES.test(type) || LANGUAGE.has(word)) continue;
      const before = line.slice(0, m.index).trimEnd();
      const after = line.slice(m.index + word.length);
      const last = /[\p{L}_$]+$/u.exec(before)?.[0] ?? "";
      const kind = MAKES_TYPE.has(last) ? "class"
        : MAKES_FUNCTION.has(last) ? "function"
        : MAKES_SPACE.has(last) ? "namespace"
        : /@$/.test(before) ? "decorator"
        : /^[A-Z][A-Z0-9_]+$/.test(word) ? "constant"
        : /^[A-Z][\p{L}\p{N}]*[a-z]/u.test(word) ? "class"
        : /^\s*(\(|!\()/.test(after) ? (/(\.|->|::)$/.test(before) ? "method" : "function")
        : /(\.|->)$/.test(before) && !/\.\.$/.test(before) ? "property"
        : null;
      if (kind) out.push([n, m.index, word.length, kind]);
    }
  });
  return out;
}

/** In the way the editor takes them: each from the one before. */
export function asTokens(all: readonly Guess[], kinds: readonly string[]): Uint32Array {
  const data = new Uint32Array(all.length * 5);
  let [line, column] = [0, 0];
  all.forEach(([n, at, length, kind], i) => {
    data.set([n - line, n === line ? at - column : at, length, kinds.indexOf(kind), 0], i * 5);
    [line, column] = [n, at];
  });
  return data;
}

/** As the editor has them, back to places from the start of the text. */
export function fromTokens(data: ArrayLike<number>, kinds: readonly string[]): Guess[] {
  const out: Guess[] = [];
  let [line, column] = [0, 0];
  for (let i = 0; i + 4 < data.length; i += 5) {
    if (data[i]! > 0) column = 0;
    line += data[i]!;
    column += data[i + 1]!;
    out.push([line, column, data[i + 2]!, kinds[data[i + 3]!] ?? ""]);
  }
  return out;
}

/** The end of what begins at `i`: a text, or everything inside of a bracket. */
function past(text: string, i: number): number {
  const open = text[i]!;
  if (open === "{") {
    let depth = 0;
    for (let k = i; k < text.length; k++) {
      if (text[k] === "{") depth++;
      else if (text[k] === "}" && --depth === 0) return k + 1;
      else if (text[k] === '"' || text[k] === "'" || text[k] === "`") k = past(text, k) - 1;
    }
    return text.length;
  }
  const end = text.indexOf(open, i + 1);
  return end < 0 ? text.length : end + 1;
}

/** Tags and what is set in them, where the page is written inside of the code. The editor sees only names there. */
export function tagKinds(text: string, pieces: readonly (readonly Piece[])[]): Guess[] {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  let row = 0;
  const place = (at: number): [number, number] => {
    while (row > 0 && starts[row]! > at) row--;
    while (row + 1 < starts.length && starts[row + 1]! <= at) row++;
    return [row, at - starts[row]!];
  };
  const out: Guess[] = [];
  for (const m of text.matchAll(/(?<![\p{L}\p{N}_$)\]]\s?)<(\/?)([A-Za-z][\w.:-]*)/gu)) {
    const from = m.index + 1 + m[1]!.length;
    const name = m[2]!;
    const [line, column] = place(m.index);
    const own = pieces[line]?.findLast((p) => p.offset <= column)?.type ?? "";
    if (/^(string|comment|regexp)/.test(own)) continue;
    const found: Guess[] = /^[a-z][^.]*$/.test(name) ? [[...place(from), name.length, "tag"]] : [];
    let i = from + name.length;
    let whole = false;
    while (i < text.length) {
      const c = text[i]!;
      if (c === ">" || (c === "/" && text[i + 1] === ">")) {
        whole = true;
        break;
      }
      if (/\s|=/.test(c)) i++;
      else if (c === "{" || c === '"' || c === "'") i = past(text, i);
      else {
        const word = /^[A-Za-z_$][\w:.-]*/.exec(text.slice(i, i + 200))?.[0];
        if (!word) break;
        found.push([...place(i), word.length, "attribute.name"]);
        i += word.length;
      }
    }
    if (whole) out.push(...found);
  }
  return out;
}

/** The first ones win where two say something about the same letters. */
export function together(first: readonly Guess[], more: readonly Guess[]): Guess[] {
  const taken = new Set(first.map(([line, column]) => `${line}:${column}`));
  return [...first, ...more.filter(([line, column]) => !taken.has(`${line}:${column}`))].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}
