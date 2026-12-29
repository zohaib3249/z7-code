import { DIMS, closeness, meaningOf } from "./meaning.ts";
import { inWords, type Sym } from "./store.ts";
import { ideasOf, stem } from "./synonyms.ts";
import { isTestFile } from "./types.ts";
import type { View } from "./view.ts";

// Who looks for something seldom knows what it is called. So a name counts, other words for it, one that is misspelt, and what it
// means. There is always an answer: the closest there is.

const NOISE = new Set("a an the of for in on to at by with from and or is are be do does did we i my our your you it its this that these those where which what who how when why there here all any some code codes function functions method class file files thing stuff part logic please want need used use using handle handles handled happens happen".split(" "));
/** So close in meaning is about the same thing. */
const CLOSE = 0.42;

export interface Found {
  s: Sym;
  /** One of the words, or another word for it, stands in it. False = only its meaning is close. */
  said: boolean;
}

interface Words {
  name: Set<string>;
  above: Set<string>;
  about: Set<string>;
  path: Set<string>;
}
interface Index {
  words: Words[];
  /** In how many it stands. */
  often: Map<string, number>;
}
const indexes = new WeakMap<View, Index>();
const stemsOf = (text: string) => new Set(inWords(text).toLowerCase().split(" ").filter((w) => w.length > 1).map(stem));

function indexOf(view: View): Index {
  const known = indexes.get(view);
  if (known) return known;
  const often = new Map<string, number>();
  const paths = new Map<string, Set<string>>();
  const words = view.means().who.map((s): Words => {
    let path = paths.get(s.path);
    if (!path) paths.set(s.path, (path = stemsOf(s.path.split("/").slice(-3).join(" ").replace(/\.\w+$/, ""))));
    const parent = s.parent === null ? undefined : view.byId.get(s.parent);
    const one: Words = { name: joined(stemsOf(s.name), s.name), above: parent ? stemsOf(parent.name) : new Set(), about: stemsOf(s.doc.slice(0, 600)), path };
    for (const w of new Set([...one.name, ...one.about])) often.set(w, (often.get(w) ?? 0) + 1);
    return one;
  });
  const index = { words, often };
  indexes.set(view, index);
  return index;
}
/** "sign_in" is also found as "signin". */
function joined(all: Set<string>, name: string): Set<string> {
  const parts = inWords(name).toLowerCase().split(" ").filter(Boolean);
  for (let i = 0; i + 1 < parts.length && i < 6; i++) all.add(stem(parts[i]! + parts[i + 1]!));
  return all;
}

/** The word in this code that was most likely meant: "adress" → "address". */
function meantWord(word: string, often: ReadonlyMap<string, number>): string | null {
  const most = word.length >= 8 ? 2 : word.length >= 4 ? 1 : 0;
  let best: { w: string; n: number; count: number } | null = null;
  if (most > 0) for (const [w, count] of often) {
    if (Math.abs(w.length - word.length) > most || w[0] !== word[0]) continue;
    const n = steps(word, w, most);
    if (n <= most && (!best || n < best.n || (n === best.n && count > best.count))) best = { w, n, count };
  }
  return best?.w ?? null;
}
/** How many letters are different; two that changed places count once. */
function steps(a: string, b: string, most: number): number {
  let [old, row] = [[] as number[], Array.from({ length: b.length + 1 }, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j]!, old[j - 2]! + 1);
    }
    if (Math.min(...next) > most) return most + 1;
    [old, row] = [row, next];
  }
  return row[b.length]!;
}

/** The best first. */
export function search(view: View, asked: string, most: number): Found[] {
  const plain = inWords(asked).toLowerCase().split(" ").filter(Boolean);
  const kept = plain.filter((w) => !NOISE.has(w));
  const words = (kept.length > 0 ? kept : plain).slice(0, 12);
  if (words.length === 0) return [];
  const { all, who } = view.means();
  const { words: said, often } = indexOf(view);
  // Phrases first: in "log in" the "in" counts.
  const ideas = ideasOf(plain).filter((d) => d.whole.length > 0 || words.some((w) => stem(w) === d.own[0])).map((d) => ({ ...d, own: d.own.flatMap((w) => (d.whole.length > 0 || often.has(w) || d.also.some((o) => often.has(o)) ? [w] : [w, meantWord(w, often) ?? w])) }));
  const total = who.length || 1;
  // A word that stands everywhere says little.
  const rare = (w: string) => Math.log(1 + total / (1 + (often.get(w) ?? 0)));
  const weights = ideas.map((d) => Math.max(1, Math.min(8, ...(d.whole.length > 0 ? d.whole : d.own.slice(-1)).map(rare))));
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const meant = [meaningOf(words.join(" ")), ideas.some((d) => d.text) ? meaningOf([words.join(" "), 1], [ideas.map((d) => d.text).join(" "), 0.8]) : null].filter((m) => m !== null);
  const at = (w: Words, forms: readonly string[]) => (forms.some((f) => w.name.has(f)) ? 1 : forms.some((f) => w.about.has(f)) ? 0.45 : forms.some((f) => w.above.has(f)) ? 0.4 : forms.some((f) => w.path.has(f)) ? 0.35 : 0);
  const both = (w: Words, forms: readonly string[]) => (forms.length === 0 ? 0 : forms.every((f) => w.name.has(f)) ? 1 : forms.every((f) => w.name.has(f) || w.about.has(f) || w.above.has(f)) ? 0.5 : 0);
  const name = asked.trim().toLowerCase();
  const scored: { s: Sym; said: boolean; n: number; exact: boolean }[] = [];
  who.forEach((s, i) => {
    const w = said[i]!;
    let hits = 0;
    let found = 0;
    ideas.forEach((d, k) => {
      const n = Math.max(at(w, d.own), both(w, d.whole), 0.7 * at(w, d.also));
      if (n > 0) found++;
      hits += n * weights[k]!;
    });
    let close = 0;
    for (const m of meant) close = Math.max(close, closeness(m, all, i * DIMS));
    const exact = s.name.toLowerCase() === name ? 3 : 0;
    // A name that says more than was asked for is about something else too.
    const loose = Math.min(0.12, 0.02 * Math.max(0, w.name.size - 2 * ideas.length));
    const n = exact + (hits / sum) * (0.6 + 0.4 * (found / ideas.length)) + close * 0.9 - loose - (isTestFile(s.path) ? 0.5 : 0) - (s.kind === "constant" ? 0.12 : 0) - (/^(interface|type)$/.test(s.kind) ? 0.1 : 0) + (s.open ? 0.02 : 0) + (/^(class|component|widget|route)$/.test(s.kind) ? 0.03 : 0);
    scored.push({ s, said: exact > 0 || found > 0 || close >= CLOSE, n, exact: exact > 0 });
  });
  scored.sort((a, b) => b.n - a.n || a.s.path.localeCompare(b.s.path) || a.s.line - b.s.line);
  const best = scored.find((x) => !x.exact)?.n ?? 0;
  const out: Found[] = [];
  const seen = new Set<string>();
  for (const { s: hit, said: is, n } of scored) {
    // Far behind the best is no answer any more, and each one costs who reads it.
    if (out.length >= most || (n < best * 0.5 && !is && scored[0]!.said) || (out.length >= 5 && (n < best * 0.5 || !scored[0]!.said))) break;
    // A route and the function that answers are one thing.
    const [handler, second] = hit.kind === "route" ? view.apisOf(hit).flatMap((a) => a.handlers) : [];
    const s = handler && (!second || second === handler) && handler.kind !== "class" ? handler : hit;
    const key = `${s.path}\0${s.line}\0${s.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ s, said: is });
  }
  return out;
}
