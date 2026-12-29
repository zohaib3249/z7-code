import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { inWords } from "./store.ts";
import type { ReadFile } from "./types.ts";

// What words mean, as numbers: two texts about the same thing lie close to each other, also when they share no word ("log
// in" and "authenticate"). It is a table of 62,500 words with 256 numbers each, made for finding code (blink-code-16M-int8,
// see docs/licences/search-words.txt). A text is the middle of its words, so this costs next to nothing, and nothing leaves the computer.

export const DIMS = 256;
const MOST_WORDS = 400;
const LONGEST_WORD = 100;

interface Table {
  ids: Map<string, number>;
  numbers: Int8Array;
}
let table: Table | null = null;
function load(): Table {
  if (table) return table;
  const folder = join(import.meta.dirname, "meaning");
  const ids = new Map(readFileSync(join(folder, "words.txt"), "utf8").split("\n").map((w, i) => [w, i]));
  const file = join(folder, "vectors.safetensors");
  const fd = openSync(file, "r");
  try {
    // First how long the head is, then the head, then the numbers.
    const size = Buffer.alloc(8);
    readSync(fd, size, 0, 8, 0);
    const from = 8 + Number(size.readBigUInt64LE());
    const numbers = new Int8Array(ids.size * DIMS);
    if (statSync(file).size - from !== numbers.length) throw new Error("the word table for the search does not fit its words");
    readSync(fd, numbers, 0, numbers.length, from);
    return (table = { ids, numbers });
  } finally {
    closeSync(fd);
  }
}

/** The pieces the table knows: "refunding" may be "refund" and "##ing". */
function pieces(text: string, ids: ReadonlyMap<string, number>): number[] {
  const out: number[] = [];
  const plain = text.toLowerCase().normalize("NFD").replace(/\p{Mn}+/gu, "");
  for (const [word] of plain.matchAll(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}\p{C}]/gu)) {
    if (word.length > LONGEST_WORD) continue;
    const mine: number[] = [];
    for (let from = 0; from < word.length; ) {
      let to = word.length;
      let id: number | undefined;
      for (; to > from; to--) if ((id = ids.get((from === 0 ? "" : "##") + word.slice(from, to))) !== undefined) break;
      if (id === undefined) {
        mine.length = 0;
        break;
      }
      mine.push(id);
      from = to;
    }
    out.push(...mine);
    if (out.length >= MOST_WORDS) break;
  }
  return out;
}

/** Each text by its own weight. Null = none of the words is known. Its length is always the same, so two are compared by multiplying. */
export function meaningOf(...texts: readonly (string | readonly [string, number])[]): Int8Array | null {
  const { ids, numbers } = load();
  const sum = new Float64Array(DIMS);
  for (const t of texts) {
    const [text, weight] = typeof t === "string" ? ([t, 1] as const) : t;
    const all = pieces(text, ids);
    for (const id of all) for (let i = 0, at = id * DIMS; i < DIMS; i++) sum[i]! += (numbers[at + i]! * weight) / all.length;
  }
  let length = 0;
  for (const n of sum) length += n * n;
  length = Math.sqrt(length);
  if (length === 0) return null;
  // One number is hardly ever above a third of the length.
  return Int8Array.from(sum, (n) => Math.max(-127, Math.min(127, Math.round((n / length) * SCALE))));
}
const SCALE = 380;

/** Of all that stands in a file: by its name and what is said about it, and a little by what it calls and which fields it has. */
export function meaningsOf(file: ReadFile): (Int8Array | null)[] {
  const inside = file.symbols.map((): string[] => []);
  for (const u of file.uses) if (u.by !== null && u.how !== "names" && inside[u.by]!.length < 14 && u.name.length > 3) inside[u.by]!.push(u.how === "asks" ? u.name.replace(/[@{}/]+/g, " ") : inWords(u.name));
  for (const x of file.shapes) if (x.by !== null && x.way === "has") inside[x.by]!.push(...(x.shape.f ?? []).slice(0, 14).map((f) => inWords(f.n)));
  return file.symbols.map((s, i) => {
    const name = s.kind === "route" ? s.name.replace(/[^\w]+/g, " ") : inWords(s.name);
    const above = s.parent === null ? "" : inWords(file.symbols[s.parent]!.name);
    return meaningOf([`${name} ${s.doc.slice(0, 300)}`, 1], [above, 0.2], [inside[i]!.join(" "), 0.25]);
  });
}

/** 1 = the same, 0 = nothing in common. `all` holds many, one after the other. */
export function closeness(a: Int8Array, all: Int8Array, at = 0): number {
  let sum = 0;
  for (let i = 0; i < DIMS; i++) sum += a[i]! * all[at + i]!;
  return sum / (SCALE * SCALE);
}
